const express = require('express');
const mongoose = require('mongoose');
const Call = require('../../model/Rojgar Modal/ConsultantCallModel');
const {authMiddleware} = require('../../middlewares/authMiddlewares');
const router = express.Router();
router.use((req,res,next)=>process.env.CONSULTANT_CALL_TEST_ENABLED === "true" ? next() : res.status(503).json({message:"Consultant test calls are disabled"}));
router.use(authMiddleware);
router.use((req,res,next)=>{
  const id = req.userId || req.user?._id || req.user?.id;
  if (!id || !mongoose.isValidObjectId(String(id))) return res.status(401).json({message:'Login required'});
  req.callUser = String(id); res.set('Cache-Control','no-store'); next();
});
const wrap = fn => (req,res,next)=>Promise.resolve(fn(req,res)).catch(next);
const active = ()=>({expiresAt:{$gt:new Date()}, endedAt:null});
const member = req=>({_id:req.params.id,$or:[{host:req.callUser},{guest:req.callUser}]});
const valid = (req,res,next)=>mongoose.isValidObjectId(req.params.id)?next():res.status(404).json({message:'Room not found'});
router.post('/',wrap(async(req,res)=>{
  const minutes=Number(req.body.minutes);
  if (!Number.isInteger(minutes)||minutes<1||minutes>120) return res.status(400).json({message:'Invalid duration'});
  // Test-only room: no payment authorization. Random invite secret is stored as a hash.
  const secret=require('crypto').randomBytes(32).toString('hex');
  const room=await Call.create({host:req.callUser,minutes,inviteHash:require('crypto').createHash('sha256').update(secret).digest('hex'),expiresAt:new Date(Date.now()+10*60000)});
  res.status(201).json({id:String(room._id),secret});
}));
router.post('/:id/join',valid,wrap(async(req,res)=>{
  const secret=req.body.secret;
  if(typeof secret!=='string'||!/^[a-f0-9]{64}$/.test(secret)) return res.status(403).json({message:'Invalid invitation'});
  const hash=require('crypto').createHash('sha256').update(secret).digest('hex');
  const room=await Call.findOneAndUpdate({_id:req.params.id,inviteHash:hash,host:{$ne:req.callUser},$or:[{guest:null},{guest:req.callUser}],...active()},{$set:{guest:req.callUser}},{new:true,strictQuery:false});
  if(!room) return res.status(403).json({message:'Invitation unavailable'});
  res.json({id:String(room._id),minutes:room.minutes});
}));
router.get('/:id',valid,wrap(async(req,res)=>{
  const room=await Call.findOne(member(req)).select('-inviteHash');
  if(!room) return res.status(404).json({message:'Room not found'});
  if(room.startedAt && Date.now()>=+room.startedAt+room.minutes*60000 && !room.endedAt) {await Call.updateOne({_id:room._id,endedAt:null},{$set:{endedAt:new Date()}});room.endedAt=new Date();}
  res.json({host:room.host,guest:room.guest,offer:room.offer,answer:room.answer,hostIce:room.hostIce,guestIce:room.guestIce,startedAt:room.startedAt,endedAt:room.endedAt||(+room.expiresAt<=Date.now()?new Date():null)});
}));
router.post('/:id/signal',valid,wrap(async(req,res)=>{
  const room=await Call.findOne({...member(req),...active()});
  if(!room|| (room.startedAt&&Date.now()>=+room.startedAt+room.minutes*60000)) return res.status(409).json({message:'Room closed'});
  const host=room.host===req.callUser; const {kind,value}=req.body;
  if(!value||JSON.stringify(value).length>24000) return res.status(400).json({message:'Invalid signal'});
  let update, filter={...member(req),...active()};
  if(kind==='offer'&&host&&value.type==='offer'&&typeof value.sdp==='string'){filter.offer={$exists:false};update={$set:{offer:{type:value.type,sdp:value.sdp}}};}
  else if(kind==='answer'&&!host&&room.offer&&value.type==='answer'&&typeof value.sdp==='string'){filter.answer={$exists:false};update={$set:{answer:{type:value.type,sdp:value.sdp}}};}
  else if(kind==='ice'&&typeof value.candidate==='string'){const field=host?'hostIce':'guestIce';filter[`${field}.255`]={$exists:false};update={$push:{[field]:value}};}
  else return res.status(400).json({message:'Invalid signal'});
  const result=await Call.findOneAndUpdate(filter,update,{new:true}); if(!result)return res.status(409).json({message:'Signal rejected'}); res.json({ok:true});
}));
router.post('/:id/connected',valid,wrap(async(req,res)=>{
  // Start common timer only after the peer connection reports connected.
  const room=await Call.findOne({...member(req),...active(),answer:{$exists:true}});
  if(!room)return res.status(409).json({message:'Room not ready'});
  await Call.updateOne({_id:room._id,startedAt:null,endedAt:null},{$set:{startedAt:new Date(),expiresAt:new Date(Date.now()+(room.minutes+10)*60000)}});
  res.json({ok:true});
}));
router.post('/:id/end',valid,wrap(async(req,res)=>{await Call.updateOne({...member(req),endedAt:null},{$set:{endedAt:new Date()}});res.json({ok:true});}));
module.exports=router;
