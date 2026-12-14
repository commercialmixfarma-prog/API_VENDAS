const express = require('express');
const {buscarPromocoes,buscarPromocoesEmpresa,empresasDisponiveis} = require('../services/promocoesQuery');
const {requireAuth} = require('../middleware/auth');
const {limitReads} = require('../middleware/readLimits');
const router=express.Router();
router.use(requireAuth);

// Promoções não usam período: o filtro é a data fim exata da promoção.
function validateDataFim(req,res,next) {
  const {dataFim}=req.query;
  const d=typeof dataFim==='string' && /^\d{4}-\d{2}-\d{2}$/.test(dataFim) ? new Date(`${dataFim}T00:00:00Z`) : null;
  if(!d || Number.isNaN(d.getTime()) || d.toISOString().slice(0,10)!==dataFim)
    return res.status(400).json({success:false,error:'Parâmetro dataFim obrigatório no formato YYYY-MM-DD.'});
  next();
}
function validateEmpresa(req,res,next) {
  const empresa=String(req.params.empresa||'').trim().toUpperCase();
  const validas=empresasDisponiveis();
  if(!validas.includes(empresa))
    return res.status(400).json({success:false,error:`Empresa inválida. Use: ${validas.join(', ')}.`});
  req.params.empresa=empresa;
  next();
}

router.get('/',validateDataFim,limitReads,async(req,res,next)=>{
  try {
    const {dataFim}=req.query;
    const data=await buscarPromocoes(dataFim);
    res.json({success:true,total:data.length,data,filtro:{dataFim}});
  } catch(err) {next(err);} finally {req.releaseReadSlot();}
});
router.get('/por-empresa/:empresa',validateDataFim,validateEmpresa,limitReads,async(req,res,next)=>{
  try {
    const {dataFim}=req.query, empresa=req.params.empresa;
    // Consulta somente a empresa pedida, em vez de carregar todas e filtrar em memória.
    const data=await buscarPromocoesEmpresa(empresa,dataFim);
    res.json({success:true,total:data.length,empresa,data,filtro:{dataFim}});
  } catch(err) {next(err);} finally {req.releaseReadSlot();}
});
module.exports=router;
