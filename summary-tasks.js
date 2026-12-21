'use strict';
// One admission list, independent provider limits. Always remove the completed
// job by identity: work can now finish in any order, including on the same tab.
const summarySlots={
  chatgpt:{limit:3,used:0,waiting:[]},
  groq:{limit:2,used:0,waiting:[]}
};
let summaryPulse, limitsReady=false, pumping=false;
function applySummaryLimits(value){
  for(const [name,fallback] of [['chatgpt',3],['groq',2]]){
    const n=value?.[name];
    summarySlots[name].limit=Number.isInteger(n)?Math.max(1,Math.min(n,8)):fallback;
  }
  limitsReady=true;
  pumpSummaryTasks();
}
chrome.storage.onChanged?.addListener((changes,area)=>{
  if(area!=='local')return;
  if(changes.summaryLimits)applySummaryLimits(changes.summaryLimits.newValue);
  const library=changes.videoLibraryState;
  if(library?.newValue?.pending&&library.oldValue?.pending){
    const saved=library.oldValue.pending.filter(r=>!library.newValue.pending.some(t=>t.id===r.id));
    if(saved.length)void editNotices(items=>{
      const old=items.length;
      for(let i=old-1;i>=0;i--)if(items[i].kind==='library'&&saved.some(r=>r.id===items[i].recordId))items.splice(i,1);
      if(items.length!==old)return false;
    });
  }
});
(async()=>{
  let stored;
  try{stored=await chrome.storage.local.get('summaryLimits');}catch{}
  if(!limitsReady)applySummaryLimits(stored?.summaryLimits);
})();
function summaryStatus(task,text){
  if(!task)return;
  task.statusText=text;
  _updateActiveTranscribeTask(task.taskKey??task.tabId,text);
}
function runSummaryJob(data,run){
  const task=data.legacyTask||data.task;
  return new Promise((resolve,reject)=>{
    _summaryQueue.push({task,taskKey:task?.taskKey??data.biliTabId,sourceTabId:data.biliTabId,run,resolve,reject,started:Date.now()});
    if(!summaryPulse)summaryPulse=setInterval(()=>{chrome.runtime.getPlatformInfo?.().catch(()=>{});},20000);
    summaryStatus(task,'已接收，等待处理');
    pumpSummaryTasks();
  });
}
async function executeSummary(job){
  try{
    if(job.task?.cancelled)throw Error('视频任务已取消');
    summaryStatus(job.task,'正在准备视频材料');
    job.resolve(await job.run());
  }catch(error){
    const task=job.task;
    if(task?.cancelled)void clearSummaryNotice(task.id,'verify');
    else if(task){
      const kind=task.delivery==='sent'?'sent':task.delivery==='unknown'?'unknown':'unsent';
      void summaryNotice(task,kind,error.message);
    }
    job.reject(error);
  }finally{
    _summaryQueue.splice(_summaryQueue.indexOf(job),1);
    if(!_summaryQueue.length){clearInterval(summaryPulse);summaryPulse=null;}
    pumpSummaryTasks();
    summaryChanged();
  }
}
async function withSummarySlot(name,task,run){
  const pool=summarySlots[name];
  await new Promise((resolve,reject)=>{
    pool.waiting.push({task,resolve,reject});
    pumpSummaryTasks();
  });
  try{
    if(task?.cancelled)throw Error('视频任务已取消');
    summaryStatus(task,name==='groq'?'正在进行 Groq 转写':'正在打开 ChatGPT');
    return await run();
  }finally{
    pool.used--;
    pumpSummaryTasks();
  }
}
function pumpSummaryTasks(){
  if(!limitsReady||pumping)return;
  pumping=true;
  try{dispatchSummaryTasks();}finally{pumping=false;}
}
function dispatchSummaryTasks(){
  for(const [name,pool] of Object.entries(summarySlots)){
    for(const item of pool.waiting.slice()){
      if(item.task?.cancelled){
        pool.waiting.splice(pool.waiting.indexOf(item),1);
        item.reject(Error('视频任务已取消'));
      }
    }
    while(pool.used<pool.limit && pool.waiting.length){
      pool.used++;
      pool.waiting.shift().resolve();
    }
    pool.waiting.forEach(({task},i)=>summaryStatus(task,'等待 '+(name==='groq'?'Groq 转写':'ChatGPT 总结')+'，前面还有 '+(pool.used+i)+' 个任务'));
  }
  // Bound material held in memory while still preparing the next videos.
  const capacity=summarySlots.chatgpt.limit===1&&summarySlots.groq.limit===1?1:summarySlots.chatgpt.limit+summarySlots.groq.limit;
  let active=_summaryQueue.filter(j=>j.running).length;
  for(const job of _summaryQueue.slice()){
    if(job.running)continue;
    if(job.task?.cancelled){job.running=true;void Promise.resolve().then(()=>executeSummary(job));continue;}
    if(active>=capacity){
      summaryStatus(job.task,'等待处理，前面还有 '+_summaryQueue.indexOf(job)+' 个任务');
      continue;
    }
    active++;
    job.running=true;
    void Promise.resolve().then(()=>executeSummary(job));
  }
}

const noticeKey='summaryAttention', notificationId='vidsift-summary-attention';
const closedSummaryMessage='目标页面已关闭，无法确认生成结果，请勿重复发送';
let noticeWrites=Promise.resolve(), desktopTimer;
const summaryViewers=new Set();
let viewRefresh;
chrome.runtime.onConnect.addListener(port=>{
  if(port.name!=='summary-view'||port.sender?.id!==chrome.runtime.id||port.sender.url?.split('#')[0]!==chrome.runtime.getURL('popup.html'))return;
  summaryViewers.add(port);
  void recheckClosedNotices();
  port.onDisconnect.addListener(()=>summaryViewers.delete(port));
});
function summaryChanged(){
  if(!summaryViewers.size||viewRefresh)return;
  viewRefresh=setTimeout(()=>{
    viewRefresh=null;
    for(const port of summaryViewers)try{port.postMessage({type:'SUMMARY_LIST_CHANGED'});}catch{summaryViewers.delete(port);}
  },100);
}
function summaryInfo(task){
  let video;
  try{video=VidSiftVideoLibrary.normalizeSource(task.source);}catch{}
  const part=task.source?.part;
  return {
    id:task.id, title:String(task.summaryTitle||task.source?.title||task.source?.videoId||'视频总结').slice(0,140)+(part>1?' · P'+part:''),
    platform:task.source?.platform, videoUrl:video?.url, tab:task.summaryTab, temporary:!!task.tempChat,
    chatgptUrl:task.tempChat?undefined:task.chatgptUrl,
    requestMessageId:task.tempChat?undefined:task.requestMessageId
  };
}
async function readNotices(){
  const local=await chrome.storage.local.get(noticeKey);
  const session=await chrome.storage.session?.get(noticeKey);
  return [...(session?.[noticeKey]||[]),...(local[noticeKey]||[])].sort((a,b)=>b.at-a.at);
}
function confirmedSummary(item,proof){
  return proof?.status==='completed'&&proof.conversationId===item.chatgptUrl.split('/').at(-1)&&
    !!proof.assistantMessageId&&!!proof.requestMessageId&&(!item.requestMessageId||item.requestMessageId===proof.requestMessageId);
}
let closedNoticeCheck;
function recheckClosedNotices(){
  if(closedNoticeCheck)return closedNoticeCheck;
  closedNoticeCheck=(async()=>{
    const notices=(await readNotices()).filter(n=>n.kind==='sent'&&!n.temporary&&n.message===closedSummaryMessage&&
      n.chatgptUrl&&VidSiftVideoLibrary.conversationUrl(n.chatgptUrl)===n.chatgptUrl);
    if(!notices.length)return;
    // Older notices have no message ID. The reader requires a unique initial request.
    const proofs=await verifySummaryIds([...new Set(notices.map(n=>n.chatgptUrl.split('/').at(-1)))]);
    const confirmed=notices.filter(n=>proofs.some(p=>confirmedSummary(n,p)));
    if(!confirmed.length)return;
    await editNotices(items=>{
      let changed=false;
      for(const n of confirmed){
        const i=items.findIndex(item=>item.id===n.id&&item.at===n.at&&item.kind===n.kind&&item.message===n.message&&
          !item.temporary&&item.chatgptUrl===n.chatgptUrl&&item.requestMessageId===n.requestMessageId);
        if(i>=0){items.splice(i,1);changed=true;}
      }
      if(changed)return false;
    });
  })().catch(()=>{/* Keep unresolved notices for the next task-list visit. */}).finally(()=>{closedNoticeCheck=null;});
  return closedNoticeCheck;
}
chrome.runtime.onInstalled?.addListener(()=>{void recheckClosedNotices();});
async function paintBadge(count){
  if(!chrome.action)return;
  await chrome.action.setBadgeBackgroundColor({color:'#B42318'});
  await chrome.action.setBadgeText({text:count?String(count):''});
  if(!count&&await chrome.permissions?.contains({permissions:['notifications']}))await chrome.notifications?.clear(notificationId);
}
function scheduleDesktop(){
  if(desktopTimer)return;
  desktopTimer=setTimeout(async()=>{
    desktopTimer=null;
    try{
      if(!await chrome.permissions?.contains({permissions:['notifications']}))return;
      const count=(await readNotices()).length;
      if(count)await chrome.notifications.create(notificationId,{
        type:'basic',iconUrl:'icons/a3-v1-128.png',title:'知行视频总结 · 有任务需要处理',
        message:'共 '+count+' 个任务需要处理。点击查看原因和下一步。'
      });
    }catch(error){console.warn('视频总结桌面通知不可用',error.message);}
  },1600);
}
// Serialize only short storage updates. Temporary chats and live verification
// prompts never enter persistent history.
function editNotices(change){
  noticeWrites=noticeWrites.then(async()=>{
    const items=await readNotices();
    const alert=change(items);
    if(alert===undefined)return;
    const session=items.filter(i=>i.temporary||i.kind==='verify');
    const local=items.filter(i=>!i.temporary&&i.kind!=='verify');
    await chrome.storage.local.set({[noticeKey]:local});
    await chrome.storage.session?.set({[noticeKey]:session});
    summaryChanged();
    if(alert&&chrome.permissions)scheduleDesktop();
    await paintBadge(items.length);
  }).catch(error=>console.warn('视频总结提醒更新失败',error.message));
  return noticeWrites;
}
function clearSummaryNotice(id,kind){
  return editNotices(items=>{
    const i=items.findIndex(item=>item.id===id&&(!kind||item.kind===kind));
    if(i<0)return;
    items.splice(i,1);
    return false;
  });
}
function summaryNotice(task,kind,message,extra={}){
  const next={...summaryInfo(task),kind,message:VidSiftDiagnostics.safeMessage(message).slice(0,300),at:Date.now(),...extra};
  return editNotices(items=>{
    const i=items.findIndex(item=>item.id===next.id);
    if(i>=0){
      if(items[i].kind===kind&&!(!items[i].recordId&&next.recordId))return;
      if(items[i].kind==='library'&&kind==='sent'&&/书库/.test(message))return;
      if(kind==='library'&&!['verify','library'].includes(items[i].kind))return;
      items.splice(i,1);
    }
    items.unshift(next);
    return true;
  });
}
function activeSummaries(){
  return _summaryQueue.filter(j=>j.task&&!j.task.cancelled).map(j=>({
    ...summaryInfo(j.task),at:j.started,kind:'active',
    message:_getActiveTranscribeTask(j.taskKey)?.statusText||j.task.statusText||'等待处理'
  }));
}
chrome.runtime.onMessage.addListener((msg,sender,reply)=>{
  if(!['SUMMARY_LIST','SUMMARY_DISMISS','SUMMARY_SAVE'].includes(msg?.type))return false;
  if(sender.id!==chrome.runtime.id||sender.url?.split('#')[0]!==chrome.runtime.getURL('popup.html'))return false;
  (async()=>{
    await noticeWrites;
    if(msg.type==='SUMMARY_DISMISS')await clearSummaryNotice(msg.id);
    if(msg.type==='SUMMARY_SAVE'){
      const item=(await readNotices()).find(i=>i.id===msg.id&&i.kind==='library');
      if(!item?.recordId)throw Error('请在设置中检查书库待保存记录');
      await _videoLibrary.drain(item.recordId);
      if((await _videoLibrary.read()).pending.some(r=>r.id===item.recordId))throw Error('书库尚未确认保存，请检查书库联动设置。');
      await clearSummaryNotice(item.id,'library');
    }
    const notices=await readNotices();
    // Tab IDs are valid for one browser session only.
    for(const item of notices){
      if(item.tab&&_targetSourceTabs.get(item.tab)?.id!==item.id&&!_summaryQueue.some(j=>j.task?.id===item.id&&j.task.summaryTab===item.tab))delete item.tab;
    }
    reply({ok:true,notices,active:activeSummaries().filter(t=>!notices.some(n=>n.id===t.id))});
  })().catch(e=>reply({ok:false,error:e.message}));
  return true;
});
function openSummaryList(id){
  if(id!==notificationId)return;
  chrome.tabs.create({url:chrome.runtime.getURL('popup.html#tasks')}).catch(()=>{});
}
function connectDesktop(){
  const clicked=chrome.notifications?.onClicked;
  if(clicked&&!clicked.hasListener(openSummaryList))clicked.addListener(openSummaryList);
}
connectDesktop();
chrome.permissions?.onAdded?.addListener(connectDesktop);
if(chrome.action)void readNotices().then(items=>paintBadge(items.length)).catch(()=>{});
