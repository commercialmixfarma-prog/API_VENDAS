const express = require('express');
const {buscarComissoes,buscarComissoesUf} = require('../services/comissoesQuery');
const {requireAuth} = require('../middleware/auth');
const {validatePeriod,validateUf,limitReads} = require('../middleware/readLimits');
const router=express.Router();
router.use(requireAuth);
router.get('/',validatePeriod,limitReads,async(req,res,next)=>{
  try {
    const {dataInicio,dataFim}=req.query;
    const data=await buscarComissoes(dataInicio,dataFim);
    res.json({success:true,total:data.length,data,periodo:{dataInicio,dataFim}});
  } catch(err) {next(err);} finally {req.releaseReadSlot();}
});
router.get('/por-uf/:uf',validatePeriod,validateUf,limitReads,async(req,res,next)=>{
  try {
    const {dataInicio,dataFim}=req.query, uf=req.params.uf;
    const data=await buscarComissoesUf(uf,dataInicio,dataFim);
    res.json({success:true,total:data.length,uf,data,periodo:{dataInicio,dataFim}});
  } catch(err) {next(err);} finally {req.releaseReadSlot();}
});
module.exports=router;
