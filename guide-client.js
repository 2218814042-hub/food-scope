const guideURL='@@GUIDE_URL@@';
let access=null,signingKey=null,sessionNumber=0;
const states={queued:'等待云端启动',running:'读取文献、生成与审核中',missing:'摘要不足',rejected:'未通过审核',approved:'已发布'};
const guideNote='两人每天共享 5 篇，按北京时间零点重置。确认后立即请求云端处理，审核通过后本页自动显示。可关闭页面，稍后再来查看。无可用摘要会退回名额，生成后审核未通过仍占名额。';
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
async function signRequest(key,action,id='',at=Date.now()){
 const msg=new TextEncoder().encode(JSON.stringify(['food-scope:v1',action,id,at]));
 const mac=await crypto.subtle.sign('HMAC',key,msg);
 const signature=Array.from(new Uint8Array(mac),n=>n.toString(16).padStart(2,'0')).join('');
 return {action,id,at,signature};
}
function requestButton(a,i){
 if(approved(a))return '';
 const record=access?.requests.find(j=>j.id===ident(a));
 return '<button type="button" class="request" data-item="'+i+'" onclick="openGuide('+i+')">'+(states[record?.state]||'申请导读')+'</button>';
}
function syncAccess(){
 $('queueLabel').textContent=access?'导读申请 · 剩余 '+access.left+'/5':'导读申请';
 document.querySelectorAll('.request').forEach(el=>{
  const i=Number(el.dataset.item),a=i<0?detail:list[i];
  if(a)el.outerHTML=requestButton(a,i);
 });
}
function exitReader(){
 sessionNumber++;signingKey=null;access=null;clearTimeout(pollTimer);dispatchWait.clear();syncAccess();
}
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
 modal('导读授权','<form id="unlock" class="editor"><label>个人授权码<input name="code" type="password" required maxlength="64" autocomplete="off" autocapitalize="off" spellcheck="false"></label><p class="small">请使用原有的 32 位授权码。授权仅在当前页面有效，刷新或关闭后需重新验证。验证不会占用名额。</p><p id="readerError" class="error" role="alert"></p><div class="formActions"><button type="submit" class="primary">验证授权码</button></div></form>');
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
 const note=j?states[j.state]+(j.state==='missing'?'，已退回名额':j.state==='approved'&&!approved(edited.get(j.id))?'，正在同步':j.state==='queued'&&dispatchWait.has(j.id)?'，即时启动未确认，定时任务会补查':''):!access.left?'今日名额已用完':'';
 modal(a?'申请 AI 导读':'导读申请','<div class="editor" id="guideForm"><p><strong>今日共享剩余 '+access.left+' / 5 篇</strong>　'+esc(note)+'</p>'+
  (a?'<p>'+esc(a.zh||a.title)+'</p>':'')+
  '<p class="small">'+guideNote+'</p>'+
  (can?'<p>确认后占用 1 个共享名额。</p>':'')+
  '<div class="formActions">'+(can?'<button id="orderGuide" class="primary">确认申请</button>':'')+'<button class="link" id="checkRequests">刷新状态</button><button class="link" id="logout">退出授权</button></div><p role="alert" class="error" id="orderError"></p>'+
  (access.requests.length?'<h3>共享申请记录</h3>'+access.requests.map(row=>'<p class="job"><strong>'+esc(states[row.state])+'</strong><a data-job href="#paper='+esc(encodeURIComponent(row.id))+'">'+esc(row.title)+'</a></p>').join(''):'')+'</div>');
 const form=$('guideForm');
 form.querySelectorAll('[data-job]').forEach(el=>el.onclick=e=>{e.preventDefault();$('dialog').close();history.pushState(null,'',el.href);route(true)});
 $('logout').onclick=()=>{exitReader();$('dialog').close();flash('已退出授权')};
 async function act(order){
  for(const b of form.querySelectorAll('button'))b.disabled=true;
  try{
   if(order)await readerAPI('request',ident(a));else await readerAPI('status');
   if(form.isConnected&&$('dialog').open)guideDialog(a);
   if(order)flash(dispatchWait.has(ident(a))?'申请已保存，等待云端接收':'云端已收到申请，完成后将自动显示');
  }catch(err){
   if(!form.isConnected||!$('dialog').open)return;
   if(!signingKey)return unlockReader(a);
   if(['queued','running','limit','missing','rejected'].includes(err.message))return guideDialog(a);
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
