const { getPool, sql } = require('../config/sqlServer');
const logger = require('../config/logger');
const { databaseName, getDatabasesPorUf } = require('../config/settings');

/**
 * Fontes de promoção por empresa. Constantes do código, nunca valor de requisição.
 *   ufBanco    : chave em getDatabasesPorUf() (AL -> MIX-AL, SE -> MIX-SE)
 *   base       : valor da coluna Base / uf_Par dessa empresa
 *   planilha   : view de produtos da empresa
 *   filtraBase : no MIX-AL a base vem dos dados (Base e uf_Par); no MIX-SE é fixa 'SE'
 */
const FONTES = Object.freeze({
  'MIX-AL':    { ufBanco: 'AL', base: 'AL',   planilha: 'PlanilhaDadosPro01_MTZ_AL', filtraBase: true },
  'FILIAL-AL': { ufBanco: 'AL', base: 'AL F', planilha: 'PlanilhaDadosPro01_FIL_AL', filtraBase: true },
  'MIX-PE':    { ufBanco: 'AL', base: 'PE',   planilha: 'PlanilhaDadosPro01_MTZ_PE', filtraBase: true },
  'MIX-SE':    { ufBanco: 'SE', base: 'SE',   planilha: 'PlanilhaDadosPro01_SE',     filtraBase: false },
});

/** Empresas cujo banco está configurado em ETL_UFS. */
function empresasDisponiveis() {
  const dbs = getDatabasesPorUf();
  return Object.keys(FONTES).filter((empresa) => dbs[FONTES[empresa].ufBanco]);
}

/**
 * Query de promoções: UMA empresa por execução.
 * Produtos da planilha da empresa x promoções (CabPromocao + ItensPromocao)
 * cuja data fim é exatamente @dataFim, abertas por faixa de quantidade
 * (FuncItensPromoEscalonada). Saída: 15 colunas em snake_case.
 * Granularidade: 1 linha por produto + promoção + faixa.
 *   escalonada : 'S' quando o produto tem mais de uma faixa na promoção
 *   qtd_min / qtd_max : limites da faixa (não escalonada: 1 a 999999)
 */
function buildPromocoesQuery(dbName, fonte) {
  databaseName(dbName);
  if (!/^[A-Za-z0-9_]+$/.test(fonte.planilha)) throw new Error('Planilha inválida.');
  const db = `[${dbName}].dbo`;
  const baseExpr = fonte.filtraBase ? 'LTRIM(RTRIM(pl.Base))' : '@base';
  const filtroProdutos = fonte.filtraBase ? 'WHERE LTRIM(RTRIM(pl.Base)) = @base' : '';
  const filtroPromocoes = fonte.filtraBase ? 'AND LTRIM(RTRIM(p.uf_Par)) = @base' : '';
  return `
WITH produtos AS (
    SELECT DISTINCT
        ${baseExpr}     AS Base,
        pl.EAN,
        pl.[Código]     AS Codigo,
        pl.[Descrição]  AS Descricao,
        pl.Fornecedor
    FROM ${db}.${fonte.planilha} pl
    ${filtroProdutos}
),
-- Cabeçalhos já filtrados por data e empresa (base de tudo que vem depois)
cab AS (
    SELECT
        p.Abrev_Par        AS Empresa,
        cp.Empresa_CProm,
        cp.ID_CProm,
        cp.Descricao_CProm,
        cp.DataIni_CProm,
        cp.DataFim_CProm
    FROM ${db}.CabPromocao cp
    INNER JOIN ${db}.Parametros p
        ON p.Empresa_Par = cp.Empresa_CProm
    WHERE cp.DataFim_CProm >= @dataFim
      AND cp.DataFim_CProm <  DATEADD(day, 1, @dataFim)
      ${filtroPromocoes}
),
-- Faixas: 1 chamada da função por promoção (não por item)
escalas AS (
    SELECT
        c.Empresa_CProm,
        c.ID_CProm,
        e.Prod   AS CodProduto,
        e.QtdMin,
        e.QtdMax,
        e.Preco  AS PrecoEscala,
        COUNT(*) OVER (PARTITION BY c.Empresa_CProm, c.ID_CProm, e.Prod) AS QtdFaixas
    FROM cab c
    CROSS APPLY ${db}.FuncItensPromoEscalonada(c.Empresa_CProm, c.ID_CProm) e
),
promocoes AS (
    SELECT
        c.Empresa,
        c.Empresa_CProm,
        c.ID_CProm         AS CodPromo,
        c.Descricao_CProm  AS DescricaoPromo,
        c.DataIni_CProm    AS DataInicio,
        c.DataFim_CProm    AS DataFim,
        ip.Produto_IProm   AS CodProduto,
        CASE WHEN e.QtdFaixas > 1 THEN 'S' ELSE 'N' END AS Escalonada,
        COALESCE(e.QtdMin, 1)                   AS QtdMin,
        e.QtdMax                                AS QtdMax,
        COALESCE(e.PrecoEscala, ip.Preco_IProm) AS Preco
    FROM cab c
    INNER JOIN ${db}.ItensPromocao ip
        ON ip.Empresa_IProm = c.Empresa_CProm
       AND ip.Id_IProm      = c.ID_CProm
    LEFT JOIN escalas e
        ON e.Empresa_CProm = c.Empresa_CProm
       AND e.ID_CProm      = c.ID_CProm
       AND e.CodProduto    = ip.Produto_IProm
)
SELECT
    pr.Base           AS base,
    pr.EAN            AS ean,
    pr.Codigo         AS codigo,
    pr.Descricao      AS descricao,
    pr.Fornecedor     AS fornecedor,
    pm.Empresa        AS empresa,
    pm.Empresa_CProm  AS empresa_cprom,
    pm.CodPromo       AS cod_promo,
    pm.DescricaoPromo AS descricao_promo,
    pm.DataInicio     AS data_inicio,
    pm.DataFim        AS data_fim,
    pm.Escalonada     AS escalonada,
    pm.QtdMin         AS qtd_min,
    pm.QtdMax         AS qtd_max,
    pm.Preco          AS preco
FROM produtos pr
INNER JOIN promocoes pm
    ON pm.CodProduto = pr.Codigo
ORDER BY pr.Codigo, pm.CodPromo, pm.QtdMin
`;
}

const sqlCache = new Map();
function getSqlPorEmpresa(empresa, database) {
  const key = `${empresa}:${database}`;
  if (!sqlCache.has(key)) sqlCache.set(key, buildPromocoesQuery(database, FONTES[empresa]));
  return sqlCache.get(key);
}

/** Busca as promoções de UMA empresa com a data fim informada. */
async function buscarPromocoesEmpresa(empresa, dataFim) {
  const fonte = FONTES[empresa];
  if (!fonte) throw new Error(`Empresa "${empresa}" não suportada em promoções`);
  const database = getDatabasesPorUf()[fonte.ufBanco];
  if (!database) throw new Error(`UF "${fonte.ufBanco}" não configurada em ETL_UFS`);

  const pool = await getPool();
  const request = pool.request();
  request.input('dataFim', sql.Date, dataFim);
  request.input('base', sql.VarChar(10), fonte.base);

  const start = Date.now();
  const result = await request.query(getSqlPorEmpresa(empresa, database));
  logger.debug(`Consulta de promoções ${empresa} dataFim=${dataFim}`, {
    linhas: result.recordset.length,
    durationMs: Date.now() - start,
  });
  return result.recordset;
}

/** Busca as promoções de TODAS as empresas disponíveis (sequencial). */
async function buscarPromocoes(dataFim) {
  const tudo = [];
  for (const empresa of empresasDisponiveis()) {
    const linhas = await buscarPromocoesEmpresa(empresa, dataFim);
    for (const linha of linhas) tudo.push(linha);
  }
  return tudo;
}

module.exports = {
  FONTES, empresasDisponiveis, buildPromocoesQuery, buscarPromocoes, buscarPromocoesEmpresa,
};
