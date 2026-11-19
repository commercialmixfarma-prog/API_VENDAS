const { getPool, sql } = require('../config/sqlServer');
const logger = require('../config/logger');
const { databaseName, getDatabasesPorUf } = require('../config/settings');

/**
 * Comissões sobre recebimentos — UMA UF por execução.
 * dbName e uf vêm de configuração validada por allowlist; datas são sempre parâmetros.
 */
function buildComissoesQuery(dbName, uf) {
  databaseName(dbName);
  if (!/^[A-Z]{2}$/.test(uf)) throw new Error('UF inválida.');
  const db = `[${dbName}].dbo`;
  return `
SELECT
    '${uf}'                 AS uf,
    r.Empresa_Mtrc          AS cod_empresa,
    r.Vendedor_Mov          AS cod_vendedor,
    v.nome_Vnd              AS vendedor,
    r.tipo_mtrc             AS tipo,
    r.numero_Mtrc           AS numero,
    r.seq_mtrc              AS seq,
    r.cliente_trc           AS cod_cliente,
    cli.Nome_cli            AS cliente,
    r.emissao_trc           AS emissao,
    r.vencimento_Trc        AS vencimento,
    r.valor_mtrc            AS recebido,
    r.juros                 AS juros,
    r.valor_mtrc - ISNULL(r.juros, 0) AS valor_liquido,
    r.Comissao              AS comissao,
    c.ComissaoVnd           AS perc_prec,
    r.ComBloq               AS com_bloq,
    cp.Operador_CabPed      AS canal,
    r.data_mtrc             AS data_mtrc,
    r.operacao_Mtrc         AS operacao_mtrc,
    r.orderm_mrc            AS orderm_mrc,
    r.tipodoc_opr           AS tipodoc_opr,
    r.Desconto              AS desconto,
    r.ValorVenda            AS valor_venda,
    r.ImpostosOutros        AS impostos_outros,
    r.TotaldaNotaVnd        AS total_nota_vnd,
    r.PercRec               AS perc_rec,
    r.PercVend              AS perc_vend,
    r.TipoContas_TPDoc      AS tipo_contas_tpdoc,
    r.Planilha_Mtrc         AS planilha_mtrc,
    r.Prazo                 AS prazo,
    cp.Id_CabPed            AS pedido,
    cp.SerieNfe_CabPed      AS serie,
    v.RegraComissao_Vnd     AS tipo_regra,
    rc.Descricao_RegCom     AS descricao_regra,
    c.Oper                  AS oper,
    c.Nota                  AS nota
FROM ${db}.FunComissaoRec(@dataInicio, @dataFim) AS r

LEFT JOIN ${db}.CabPedidos AS cp
       ON cp.Nota_CabPed     = r.numero_Mtrc
      AND cp.Empresa_CabPed  = r.Empresa_Mtrc
      AND cp.Cliente_CabPed  = r.cliente_trc
      AND cp.SerieNfe_CabPed = r.tipo_mtrc

LEFT JOIN ${db}.Clientes AS cli
       ON cli.id_cli      = r.cliente_trc
      AND cli.Empresa_Cli = CASE WHEN r.Empresa_Mtrc = 4 THEN 1
                                 ELSE r.Empresa_Mtrc END

LEFT JOIN ${db}.Vendedores AS v
       ON v.Id_Vnd      = r.Vendedor_Mov
      AND v.Empresa_Vnd = r.Empresa_Mtrc

LEFT JOIN ${db}.RegraComissao AS rc
       ON rc.ID_RegCom = v.RegraComissao_Vnd

OUTER APPLY (
    SELECT
        MAX(f.ComissaoVnd) AS ComissaoVnd,
        MAX(f.Oper)        AS Oper,
        MAX(f.Nota)        AS Nota
    FROM ${db}.FuncCalcRegraComissao(r.Empresa_Mtrc, cp.Id_CabPed, v.RegraComissao_Vnd) AS f
) AS c
OPTION (RECOMPILE)
`;
}

const sqlCache = new Map();
function getSqlPorUf(uf, database) {
  const key = `${uf}:${database}`;
  if (!sqlCache.has(key)) sqlCache.set(key, buildComissoesQuery(database, uf));
  return sqlCache.get(key);
}

/** Comissões de UMA UF no período (linhas cruas do SQL Server). */
async function buscarComissoesUf(uf, dataInicio, dataFim) {
  const database = getDatabasesPorUf()[uf];
  if (!database) throw new Error(`UF "${uf}" não configurada em ETL_UFS`);

  const pool = await getPool();
  const request = pool.request();
  request.input('dataInicio', sql.Date, dataInicio);
  request.input('dataFim', sql.Date, dataFim);

  const start = Date.now();
  const result = await request.query(getSqlPorUf(uf, database));
  logger.debug(`Consulta de comissões ${uf} ${dataInicio} -> ${dataFim}`, {
    linhas: result.recordset.length,
    durationMs: Date.now() - start,
  });
  return result.recordset;
}

/** Comissões de TODAS as UFs configuradas (sequencial). */
async function buscarComissoes(dataInicio, dataFim) {
  const tudo = [];
  for (const uf of Object.keys(getDatabasesPorUf())) {
    const linhas = await buscarComissoesUf(uf, dataInicio, dataFim);
    for (const linha of linhas) tudo.push(linha);
  }
  return tudo;
}

module.exports = { buildComissoesQuery, buscarComissoes, buscarComissoesUf };
