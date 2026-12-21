const guideURL='@@GUIDE_URL@@';
let access=null,signingKey=null,sessionNumber=0;
const states={queued:'排队中',running:'生成与审核中',missing:'摘要不足，已退回',rejected:'未通过，已退回',approved:'已显示'};
const guideNote='所有持码人每天合计可用 5 篇，按北京时间零点重置。处理期间暂留名额，失败自动退回。国内版在任一已授权页面显示导读后才计入申请日。每天最多尝试 7 篇，同篇当天不重复生成。同步失败只重取结果。';
const quotaLabel=()=> '今日剩余 '+(access.remaining??access.left)+' / 5 篇';
const quotaDetail=()=> '暂留 '+(access.reserved??0)+' 篇 · 还可申请 '+access.left+' 篇'+(access.attempts==null?'':' · 已尝试 '+access.attempts+' / 7 篇');
const quotaNote=()=>access.remaining===0?'今日阅读名额已用完。':access.attempts>=7?'今日已达到生成上限，明天可再申请。':!access.left?'名额或生成次数已暂留，请等待当前任务完成。':'';
const jobLabel=j=>j.state==='approved'&&!j.displayed?'待显示确认':states[j.state];
let pollTimer,publishTimer,publishing=null,watchUntil=0,dialogArticle=null,requestNo=0;
const dispatchWait=new Set();
const pendingJob=j=>j.state==='queued'||j.state==='running';
const syncing=j=>j.state==='approved'&&!approved(edited.get(j.id));
const watching=j=>pendingJob(j)||(syncing(j)&&Date.now()<watchUntil);
async function loadPublications(){
 if(publishing)return publishing;
 publishing=(async()=>{
  const ctrl=new AbortController(),timer=setTimeout(()=>ctrl.abort(),14000);
  try{
   const r=await fetch(guideURL+'/published',{signal:ctrl.signal,cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer',redirect:'error'});
   if(!r.ok)return;
   const {guides}=await r.json();
   let changed=false;
   for(const item of guides){
    if(!item.title||!item.id||!approved(item))continue;
    const old=edited.get(item.id);
    if(old&&old.title!==item.title)continue;
    if(approved(old))continue;
    edited.set(item.id,{...old,title:item.title,zh:old?.zh||item.study.zh,study:item.study});
    changed=true;
   }
   if(changed){
    if(detail?.title&&!approved(detail)&&approved(copyedit(detail)))showPaper(ident(detail),true);
    else if(!detail&&!busy&&source.some(a=>!approved(a)&&approved(copyedit(a))))draw(true);
   }
  }catch{}finally{clearTimeout(timer)}
 })().finally(()=>{publishing=null});
 return publishing;
}
function scheduleCheck(){
 clearTimeout(pollTimer);
 if(!signingKey||!access?.requests.some(watching)||document.hidden)return;
 pollTimer=setTimeout(async()=>{
  const prev=access?.requests.filter(watching)||[];
  if(!signingKey||!prev.length)return;
  try{
   await readerAPI('status');
   if(access?.requests.some(j=>j.state==='approved'&&!syncing(j)&&prev.some(p=>p.id===j.id)))flash('导读审核通过，已可阅读');
   if($('dialog').open&&$('guideForm')&&!$('checkRequests').disabled)guideDialog(dialogArticle);
  }catch{}
  scheduleCheck();
 },Date.now()<watchUntil-240000?5000:Date.now()<watchUntil?10000:60000);
}
function schedulePublic(){
 clearTimeout(publishTimer);
 if(document.hidden)return;
 loadPublications();
 publishTimer=setTimeout(schedulePublic,120000);
}
document.addEventListener('visibilitychange',()=>{schedulePublic();scheduleCheck()});
schedulePublic();

async function readerKey(code){
 if(!/^[a-f0-9]{32}$/.test(code))throw Error('locked');
 const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(code));
 return crypto.subtle.importKey('raw',digest,{name:'HMAC',hash:'SHA-256'},false,['sign']);
}
async function signRequest(key,action,id='',at=Date.now(),proof){
 const msg=new TextEncoder().encode(JSON.stringify(['food-scope:v1',action,id,at,...(proof?[proof]:[])]));
 const mac=await crypto.subtle.sign('HMAC',key,msg);
 const signature=Array.from(new Uint8Array(mac),n=>n.toString(16).padStart(2,'0')).join('');
 return {action,id,at,signature,...(proof?{proof}:{})};
}
function requestButton(a,i){
 if(approved(a))return '';
 const record=access?.requests.find(j=>j.id===ident(a));
 return '<button type="button" class="request" data-item="'+i+'" onclick="openGuide('+i+')">'+(record?jobLabel(record):'申请导读')+'</button>';
}
function syncAccess(){
 $('queueLabel').textContent=access?'导读申请 · 剩余 '+(access.remaining??access.left)+'/5':'导读申请';
 if(access&&$('guideBalance')){
  $('guideBalance').textContent=quotaLabel();
  $('guideCapacity').textContent=quotaDetail();
  for(const el of document.querySelectorAll('[data-job-state]')){
   const j=access.requests.find(x=>x.id===el.dataset.jobState);
   if(j&&el.textContent!==jobLabel(j))el.textContent=jobLabel(j);
  }
 }
 scheduleReceipt();
 document.querySelectorAll('.request').forEach(el=>{
  const i=Number(el.dataset.item),a=i<0?detail:list[i];
  if(a)el.outerHTML=requestButton(a,i);
 });
}
function exitReader(){
 sessionNumber++;signingKey=null;access=null;clearTimeout(pollTimer);dispatchWait.clear();ackLater.clear();syncAccess();
}
// Confirm only a rendered, visible, matching quick guide. A successful fetch,
// a title in the queue or a hidden tab cannot spend a reading slot.
let receiptFrame=0,ackBusy=false;
const ackLater=new Map();
function visibleGuide(node,job,entry){
 const g=approved(entry);
 if(!job||job.state!=='approved'||job.displayed!==false||!g||entry.title!==job.title||
    node.dataset.guideId!==job.id||node.dataset.evidence!==g.audit.evidenceHash||
    node.textContent!==g.quick.text||document.hidden||!node.isConnected)return false;
 if($('dialog').open&&!$('dialog').contains(node))return false;
 if(node.checkVisibility&&!node.checkVisibility({opacityProperty:true,visibilityProperty:true}))return false;
 const box=node.getBoundingClientRect();
 if(!box.width||!box.height)return false;
 const x=Math.max(0,box.left)+Math.min(innerWidth-Math.max(0,box.left),box.width)/2;
 const y=(Math.max(0,box.top)+Math.min(innerHeight,box.bottom))/2;
 return box.top<innerHeight&&box.bottom>0&&box.left<innerWidth&&box.right>0&&
   node.contains(document.elementFromPoint(x,y));
}
function scheduleReceipt(){
 if(ackBusy||receiptFrame||!signingKey||document.hidden||
    !access?.requests.some(j=>j.state==='approved'&&j.displayed===false))return;
 receiptFrame=requestAnimationFrame(()=>{receiptFrame=0;confirmVisible()});
}
async function confirmVisible(){
 if(ackBusy||!signingKey||document.hidden||!access)return;
 for(const node of document.querySelectorAll('[data-guide-id]')){
  const id=node.dataset.guideId;
  if((ackLater.get(id)?.until||0)>Date.now())continue;
  const j=access.requests.find(x=>x.id===id);
  if(!visibleGuide(node,j,edited.get(id)))continue;
  const key=signingKey,seq=requestNo;
  ackBusy=true;
  const ctrl=new AbortController(),timer=setTimeout(()=>ctrl.abort(),16000);
  try{
   const payload=await signRequest(key,'displayed',id,Date.now(),node.dataset.evidence);
   if(key!==signingKey||!visibleGuide(node,j,edited.get(id)))return;
   const r=await fetch(guideURL,{method:'POST',credentials:'omit',referrerPolicy:'no-referrer',redirect:'error',
    headers:{'Content-Type':'application/json'},body:JSON.stringify(payload),signal:ctrl.signal});
   const d=await r.json();
   if(!r.ok||!Array.isArray(d.requests)||(access?.day===d.day&&!d.requests.some(x=>x.id===id&&x.displayed)))throw Error('receipt');
   ackLater.delete(id);
   if(key===signingKey&&seq===requestNo){
    access=d;syncAccess();
   }
  }catch{
   if(key===signingKey){
    const count=(ackLater.get(id)?.count||0)+1;
    const delay=count===1?10000:count===2?60000:Infinity;
    ackLater.set(id,{count,until:Date.now()+delay});
    if(Number.isFinite(delay))setTimeout(scheduleReceipt,delay+100);
   }
  }finally{clearTimeout(timer);ackBusy=false;scheduleReceipt()}
  break;
 }
}
new MutationObserver(scheduleReceipt).observe(document.body,{childList:true,subtree:true});
document.addEventListener('scroll',scheduleReceipt,{capture:true,passive:true});
document.addEventListener('visibilitychange',scheduleReceipt);
window.addEventListener('resize',scheduleReceipt);
$('dialog').addEventListener('close',scheduleReceipt);
async function readerAPI(action,id='',key=signingKey){
 if(!key)throw Error('locked');
 const epoch=sessionNumber,seq=++requestNo;
 clearTimeout(pollTimer);
 const payload=await signRequest(key,action,id);
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),20000);
 try{
  const r=await fetch(guideURL,{method:'POST',credentials:'omit',referrerPolicy:'no-referrer',redirect:'error',
   headers:{'Content-Type':'application/json'},cache:'no-store',body:JSON.stringify(payload),signal:controller.signal});
  const d=await r.json();
  if(sessionNumber!==epoch||seq!==requestNo)throw Error('cancelled');
  if(r.status===401&&d.error==='locked'){exitReader();throw Error('locked')}
  if(Array.isArray(d.requests)&&Number.isInteger(d.left)&&d.left>=0&&d.left<=5){
   if(action==='request'&&r.ok){
    watchUntil=Date.now()+300000;
    if(d.dispatch!=='sent')dispatchWait.add(id);
   }
   if(!access&&d.requests.some(j=>pendingJob(j)||syncing(j)))watchUntil=Date.now()+300000;
   if(d.requests.some(j=>syncing(j)&&access?.requests.some(p=>p.id===j.id&&pendingJob(p))))watchUntil=Date.now()+300000;
   access=d;signingKey=key;syncAccess();
   if(d.requests.some(syncing)){
    await publishing;
    await loadPublications();
    if(sessionNumber!==epoch||seq!==requestNo)throw Error('cancelled');
   }
  }else if(r.ok)throw Error('network');
  if(!r.ok)throw Error(d.error||'network');
 }finally{clearTimeout(timer);scheduleCheck()}
}
function readerError(err){
 return ({locked:'授权码无效，请核对后重试。',clock:'请检查设备日期和时间后重试。',unknown:'原站已无法找到这篇文献。',busy:'队列繁忙，请稍后刷新。'})[err.message]||'暂时无法确认，请稍后刷新状态。';
}
function unlockReader(article){
 modal('导读授权','<form id="unlock" class="editor"><label>共享导读授权码<input name="code" type="password" required maxlength="64" autocomplete="off" autocapitalize="off" spellcheck="false"></label><p class="small">同一个 32 位导读码可供多人使用，无需注册。持码人可查看共享申请记录，每天合计 5 篇。验证不占名额，刷新或关闭后需重新验证。</p><p id="readerError" class="error" role="alert"></p><div class="formActions"><button type="submit" class="primary">验证授权码</button></div></form>');
 const form=$('unlock');
 form.elements.code.focus();
 form.onsubmit=async e=>{
  e.preventDefault();
  const item=form.elements.code;
  form.querySelector('button').disabled=true;
  try{
   const key=readerKey(item.value.trim());item.value='';
   await readerAPI('status','',await key);
   if(form.isConnected&&$('dialog').open)guideDialog(article);
  }catch(err){
   form.querySelector('button').disabled=false;
   if(form.isConnected)$('readerError').textContent=readerError(err);
  }
 };
}
function guideDialog(a){
 dialogArticle=a;
 const j=a&&access.requests.find(r=>r.id===ident(a));
 const can=a&&!j&&access.left>0&&!approved(a);
 const note=j?(syncing(j)?'审核通过，正在同步':j.state==='queued'&&dispatchWait.has(j.id)?'等待定时任务补查':''):quotaNote();
 modal(a?'申请 AI 导读':'导读申请','<div class="editor" id="guideForm"><p><strong id="guideBalance">'+quotaLabel()+'</strong>　'+esc(note)+'</p><p id="guideCapacity" class="small">'+quotaDetail()+'</p>'+
  (a?'<p>'+esc(a.zh||a.title)+'</p>':'')+
  '<p class="small">'+guideNote+'</p>'+
  (can?'<p>确认后暂留 1 个名额，失败不扣除。</p>':'')+
  '<div class="formActions">'+(can?'<button id="orderGuide" class="primary">确认申请</button>':'')+'<button class="link" id="checkRequests">刷新状态</button><button class="link" id="logout">退出授权</button></div><p role="alert" class="error" id="orderError"></p>'+
  (access.requests.length?'<h3>共享申请记录</h3>'+access.requests.map(row=>{
   const entry=edited.get(row.id),g=approved(entry);
   const preview=row.state==='approved'&&!row.displayed&&g&&entry.title===row.title?quickGuide(g,row.id):'';
   return '<p class="job"><strong data-job-state="'+esc(row.id)+'">'+esc(jobLabel(row))+'</strong><a data-job href="#paper='+esc(encodeURIComponent(row.id))+'">'+esc(row.title)+'</a></p>'+preview;
  }).join(''):'')+'</div>');
 const form=$('guideForm');
 form.querySelectorAll('[data-job]').forEach(el=>el.onclick=e=>{e.preventDefault();$('dialog').close();history.pushState(null,'',el.href);route(true)});
 $('logout').onclick=()=>{exitReader();$('dialog').close();flash('已退出授权')};
 async function act(order){
  for(const b of form.querySelectorAll('button'))b.disabled=true;
  try{
   if(order)await readerAPI('request',ident(a));
   else{ackLater.clear();await readerAPI('status')}
   if(form.isConnected&&$('dialog').open)guideDialog(a);
   if(order)flash(dispatchWait.has(ident(a))?'申请已保存，等待云端接收':'云端已收到申请，完成后将自动显示');
  }catch(err){
   if(!form.isConnected||!$('dialog').open)return;
   if(!signingKey)return unlockReader(a);
   if(['queued','running','limit','budget','missing','rejected'].includes(err.message))return guideDialog(a);
   if(err.message==='approved')await loadPublications();
   if(!form.isConnected)return;
   $('orderError').textContent=err.message==='approved'?'已有导读，关闭窗口即可查看。':readerError(err);
   $('checkRequests').disabled=false;$('logout').disabled=false;
  }
 }
 $('checkRequests').onclick=()=>act(false);
 if(can)$('orderGuide').onclick=()=>act(true);
}
async function openGuide(i){
 const a=i===undefined?null:i<0?detail:list[i];
 if(!signingKey)return unlockReader(a);
 modal('导读申请','<p id="checking" role="status">正在核对共享额度…</p>');
 const checking=$('checking');
 try{
  await readerAPI('status');
  if(checking.isConnected&&$('dialog').open)guideDialog(a);
 }catch(err){
  if(!checking.isConnected||!$('dialog').open)return;
  if(!signingKey)return unlockReader(a);
  checking.textContent=readerError(err);
 }
}
$('queueLabel').onclick=()=>openGuide();
$('dialog').addEventListener('close',()=>{if($('unlock'))$('unlock').elements.code.value=''});
