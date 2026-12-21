const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const sourceUrl='https://www.bilibili.com/video/BV123abc';
function event(){const listeners=[];return {listeners,addListener(fn){listeners.push(fn);},removeListener(fn){const i=listeners.indexOf(fn);if(i>=0)listeners.splice(i,1);}};}
function fixture({failHandoff=false,failTarget=false,pauseReady,summaryLimits}={}){
 const sent=[],created=[],getIds=[],messages=event(),connections=event(),updated=event(),removed=event();
 const dispatch=(msg,sender={})=>new Promise(resolve=>{let pending=false;for(const fn of messages.listeners){if(fn(msg,sender,resolve)===true)pending=true;}if(!pending)resolve();});
 // This fixture exercises summary dispatch; the independent playback queue is
 // disabled while its actual Chrome event/storage surfaces remain available.
 const storageArea=data=>({get:async keys=>keys==null?{...data}:Object.fromEntries((Array.isArray(keys)?keys:[keys]).map(key=>[key,data[key]])),set:async value=>Object.assign(data,value),remove:async keys=>{for(const key of Array.isArray(keys)?keys:[keys])delete data[key];}});
 const chrome={runtime:{onMessage:messages,onConnect:connections},storage:{onChanged:event(),local:storageArea({biliCompanionEnabled:false,summaryLimits}),session:storageArea({})},alarms:{onAlarm:event(),create:async()=>{},clear:async()=>{}},tabs:{onUpdated:updated,onRemoved:removed,onActivated:event(),
  async get(id){getIds.push(id);assert.ok(Number.isInteger(id),'tabs.get(integer tabId): No matching signature');return {id,url:id===20?'https://chatgpt.com/':sourceUrl,index:0,windowId:1};},
  async create(options){created.push(options);setImmediate(()=>updated.listeners.slice().forEach(fn=>fn(20,{status:'complete'})));return {id:20};},
  async sendMessage(id,msg){assert.ok(Number.isInteger(id));sent.push({id,msg});if(msg.type==='VIDSIFT_CHATGPT_PING')return {ok:true,component:'chatgpt',captureProtocol:2};if(msg.type==='VIDSIFT_BILI_PING')return {ok:true,component:'bilibili',mainReady:true};if(msg.type==='VIDSIFT_CHATGPT_CHECK_READY'){if(pauseReady)await pauseReady();return {ready:true};}if(msg.type==='VIDSIFT_CHATGPT_PREPARE_PROMPT')await dispatch({type:'VIDSIFT_TARGET_DONE',taskId:msg.taskId,ok:!failTarget,error:'upload failed'},{tab:{id}});if(msg.type==='SELF_HOSTED_TRANSCRIBE'&&failHandoff)throw new Error('content script unavailable');return {ok:true};}
 }};
 const context=vm.createContext({chrome,console,URL,AbortController,performance,setInterval,clearInterval,setTimeout:(fn,ms)=>ms===1500?setTimeout(fn,0):setTimeout(fn,ms),clearTimeout});
 context.importScripts=(...files)=>files.forEach(file=>vm.runInContext(fs.readFileSync(path.join(__dirname,'..',file),'utf8'),context,{filename:file}));
 context.importScripts('background.js');
 async function start(extra={}){const port={name:'bilibili-subtitle',onMessage:event(),onDisconnect:event(),postMessage:msg=>notifications.push(msg)};const notifications=[];connections.listeners.forEach(fn=>fn(port));await Promise.all(port.onMessage.listeners.map(fn=>fn({type:'START_TASK',taskType:'chatgpt',sourceUrl,openerTabId:7,file:{name:'video.srt',content:'hello'},...extra})));return notifications;}
 return {start,sent,created,getIds,dispatch,context,closeTab:id=>removed.listeners.forEach(fn=>fn(id))};
}
test('real legacy START_TASK with only openerTabId opens target and sends subtitle until acknowledged',async()=>{
 const f=fixture(),notes=await f.start();assert.equal(notes.some(x=>x.type==='ERROR'),false,JSON.stringify(notes));assert.equal(f.created.length,1);assert.equal(f.created[0].openerTabId,7);assert.equal(f.sent.find(x=>x.msg.type==='VIDSIFT_CHATGPT_PREPARE_PROMPT').msg.file.content,'hello');assert.equal(notes.at(-1).type,'DONE');
});

test('source closes between lookup and target creation: recover without stale placement and send once',async()=>{
 const f=fixture(),create=f.context.chrome.tabs.create;let calls=0;
 f.context.chrome.tabs.create=async options=>{calls++;if(calls===1){assert.equal(options.openerTabId,7);throw Error('No tab with id: 7.');}assert.equal(options.openerTabId,undefined);assert.equal(options.windowId,2);return create(options);};
 f.context.chrome.windows={getAll:async()=>[{id:2,focused:true}]};
 const notes=await f.start();assert.equal(notes.at(-1).type,'DONE');assert.equal(calls,2);assert.equal(f.sent.filter(x=>x.msg.type==='VIDSIFT_CHATGPT_PREPARE_PROMPT').length,1);
});

test('last source window closes: target is created in one fresh window',async()=>{
 const f=fixture(),create=f.context.chrome.tabs.create;let windows=0;
 f.context.chrome.tabs.create=async()=>{throw Error('No window with id: 1.');};
 f.context.chrome.windows={getAll:async()=>[],create:async options=>{windows++;assert.equal(options.url,'https://chatgpt.com/');return {id:3,tabs:[await create(options)]};}};
 assert.equal((await f.start()).at(-1).type,'DONE');assert.equal(windows,1);
});

test('permission or ambiguous target creation failures are never retried',async()=>{
 for(const message of ['Permission denied','Connection closed']){const f=fixture();let calls=0;f.context.chrome.tabs.create=async()=>{calls++;throw Error(message);};const notes=await f.start();assert.equal(notes.at(-1).type,'ERROR');assert.equal(calls,1);assert.equal(f.sent.filter(x=>x.msg.type==='VIDSIFT_CHATGPT_PREPARE_PROMPT').length,0);}
});
test('Groq configuration check accepts the actual options tab but rejects website messages',async()=>{
 const f=fixture();f.context.chrome.runtime.id='extension';f.context.chrome.runtime.getURL=p=>'chrome-extension://extension/'+p;let calls=0;
 f.context.NativeMediaClient=class {async groqStatus(){calls++;return {configured:true};}close(){}};
 const result=await f.dispatch({type:'VIDSIFT_GROQ_STATUS'},{id:'extension',url:'chrome-extension://extension/options.html',tab:{id:20}});
 assert.equal(result.ok,true);assert.equal(result.configured,true);assert.equal(calls,1);
 assert.equal((await f.dispatch({type:'VIDSIFT_GROQ_STATUS'},{id:'extension',url:'https://evil.test/options.html',tab:{id:20}})).ok,false);assert.equal(calls,1);
});
test('missing or malformed source tab fails explicitly without invoking tabs API',async()=>{
 for(const biliTabId of [undefined,'7',-1,1.5]){const f=fixture(),notes=await f.start({openerTabId:undefined,biliTabId});assert.match(notes.at(-1).text,/来源.*标签页/);assert.equal(f.getIds.length,0);assert.equal(f.created.length,0);}
});
test('failed self-hosted handoff releases guard and audio lock for retry',async()=>{
 const f=fixture({failHandoff:true});await f.start({taskType:'selfhosted',biliTabId:7});assert.equal((await f.dispatch({type:'GET_TAB_TRANSCRIBE_STATUS',tabId:7})).active,false);const notes=await f.start({biliTabId:7});assert.equal(notes.at(-1).type,'DONE');
});
test('explicit source ID is used and target failure releases task state',async()=>{
 const f=fixture({failTarget:true}),notes=await f.start({biliTabId:8});assert.equal(f.created[0].openerTabId,8);assert.equal(notes.at(-1).type,'ERROR');assert.match(notes.at(-1).text,/upload failed/);assert.equal((await f.dispatch({type:'GET_TAB_TRANSCRIBE_STATUS',tabId:8})).active,false);
});
test('old content events and result cannot clear or attach to a new transcription',async()=>{
 const f=fixture();await f.start({taskType:'selfhosted',biliTabId:7});const first=f.sent.find(x=>x.msg.type==='SELF_HOSTED_TRANSCRIBE').msg.taskId;
 await f.dispatch({type:'TRANSCRIBE_TASK_EVENT',state:'error',taskId:first},{tab:{id:7}});
 await f.start({taskType:'selfhosted',biliTabId:7});const second=f.sent.filter(x=>x.msg.type==='SELF_HOSTED_TRANSCRIBE').at(-1).msg.taskId;assert.notEqual(first,second);
 for(const taskId of [first,undefined]){assert.equal((await f.dispatch({type:'TRANSCRIBE_TASK_EVENT',state:'error',taskId},{tab:{id:7}})).ok,false);assert.equal((await f.dispatch({type:'GET_TAB_TRANSCRIBE_STATUS',tabId:7})).active,true);}
 assert.equal((await f.dispatch({type:'SELF_HOSTED_SRT_RESULT',taskId:first,srtContent:'old'},{tab:{id:7}})).ok,false);assert.equal(f.created.length,0);
 await f.dispatch({type:'TRANSCRIBE_TASK_EVENT',state:'error',taskId:second},{tab:{id:7}});assert.equal((await f.dispatch({type:'GET_TAB_TRANSCRIBE_STATUS',tabId:7})).active,false);
});
test('duplicate click cannot replace the current subtitle task while its target loads',async()=>{
 let release,reached;const waiting=new Promise(r=>reached=r),gate=new Promise(r=>release=r);let first=true;
 const f=fixture({summaryLimits:{chatgpt:1,groq:1},pauseReady:()=>{if(first){first=false;reached();return gate;}}});
 const current=f.start();await waiting;
 const duplicate=await f.start({biliTabId:7});assert.equal(duplicate.at(-1).type,'ERROR');
 release();assert.equal((await current).at(-1).type,'DONE');
 assert.equal(f.sent.filter(x=>x.msg.type==='VIDSIFT_CHATGPT_PREPARE_PROMPT').length,1);
});

test('AI Studio task popup resolves progress and cancellation to its source video',async()=>{
 const f=fixture();await f.start({taskType:'selfhosted',biliTabId:7});
 vm.runInContext('waitForTarget(_legacyGuard.get(7),20).catch(()=>{});_updateActiveTranscribeTask(7,"AI Studio 已收到任务");',f.context);
 const status=await f.dispatch({type:'GET_TAB_TRANSCRIBE_STATUS',tabId:20});
 assert.equal(status.sourceTabId,7);assert.equal(status.active,true);assert.match(status.statusText,/已收到任务/);
 const cancelled=await f.dispatch({type:'CANCEL_VIDEO_TASK',tabId:20});assert.equal(cancelled.ok,true);
 const terminal=await f.dispatch({type:'GET_TAB_TRANSCRIBE_STATUS',tabId:20});assert.equal(terminal.active,false);assert.equal(terminal.sourceTabId,7);
});

test('closing the source preserves its task and target, explicit cancellation still releases it',async()=>{
 const f=fixture();await f.start({taskType:'selfhosted',biliTabId:7});
 vm.runInContext('waitForTarget(_legacyGuard.get(7),20).catch(()=>{});',f.context);
 f.closeTab(7);
 assert.equal(f.sent.some(x=>x.id===20&&x.msg.type==='VIDSIFT_CANCEL_UPLOAD'),false);
 assert.equal((await f.dispatch({type:'GET_TAB_TRANSCRIBE_STATUS',tabId:20})).active,true);
 assert.equal(vm.runInContext('_legacyGuard.get(7).sourceClosed',f.context),true);
 await f.dispatch({type:'CANCEL_VIDEO_TASK',tabId:20});
 assert.equal(vm.runInContext('_targetCompletions.size',f.context),0);
});

const closedId='11111111-2222-4333-8444-555555555555';
const closedUrl='https://chatgpt.com/c/'+closedId;
const closedMessage='目标页面已关闭，无法确认生成结果，请勿重复发送';
const completedProof={ok:true,status:'completed',conversationId:closedId,requestMessageId:'request-1',assistantMessageId:'reply-1'};

test('closing a submitted target rechecks the original request without sending again',async()=>{
 const f=fixture(),ctx=f.context;
 const messages=[];
 const timer=ctx.setTimeout;
 ctx.setTimeout=(fn,ms)=>timer(fn,ms===5000?0:ms);
 ctx.chrome.tabs.query=async()=>[{id:30,url:'https://chatgpt.com/'}];
 ctx.chrome.tabs.get=async id=>({id,url:'https://chatgpt.com/',status:'complete'});
 ctx.chrome.scripting={executeScript:async()=>{}};
 ctx.chrome.tabs.sendMessage=async (tab,msg)=>{
  messages.push([tab,msg.type,msg.id]);
  if(msg.type==='VIDSIFT_SUMMARY_READER_PING')return {ok:true};
  return messages.length===2?{ok:true,status:'pending',conversationId:closedId}:completedProof;
 };
 const done=vm.runInContext("waitForTarget({id:'sent',tabId:7,summaryTab:20},20)",ctx);
 const sender={tab:{id:20},url:closedUrl,frameId:0};
 await f.dispatch({type:'VIDSIFT_TARGET_SENT',taskId:'sent'},sender);
 const binding={type:'VIDSIFT_TARGET_BOUND',taskId:'sent',chatgptUrl:closedUrl,requestMessageId:'request-1'};
 assert.equal((await f.dispatch(binding,{...sender,tab:{id:99}}))?.ok??false,false);
 await f.dispatch(binding,sender);
 f.closeTab(20);
 await done;
 assert.deepEqual(messages,[[30,'VIDSIFT_SUMMARY_READER_PING',undefined],[30,'VIDSIFT_VERIFY_SAVED_SUMMARY',closedId],[30,'VIDSIFT_VERIFY_SAVED_SUMMARY',closedId]]);
 assert.equal(vm.runInContext('_targetCompletions.size',ctx),0);
});

test('unverified or temporary tasks never reuse another reply or open a reader for a missing binding',async()=>{
 for(const [submitted,tempChat,bound] of [[false,false,false],[true,true,false],[true,false,false],[true,false,true]]){
  const f=fixture(),ctx=f.context;
  let reads=0;
  ctx.verifySummaryIds=async()=>{reads++;return [{...completedProof,requestMessageId:'different'}];};
  const task={id:'guard',tabId:7,summaryTab:20,tempChat};
  if(bound)Object.assign(task,{chatgptUrl:closedUrl,requestMessageId:'request-1'});
  const done=ctx.waitForTarget(task,20);
  if(submitted)await f.dispatch({type:'VIDSIFT_TARGET_SENT',taskId:'guard'},{tab:{id:20}});
  f.closeTab(20);
  await assert.rejects(done,/目标页面已关闭/);
  assert.equal(reads,bound?1:0);
 }
});

test('old closed-page notices clear only on matching completed proof, preserving failures and saves',async()=>{
 const f=fixture(),ctx=f.context,api=ctx.chrome;
 const old={id:'old',kind:'sent',at:10,chatgptUrl:closedUrl,message:closedMessage};
 const other=[{...old,id:'failed',message:'生成失败'},{...old,id:'save',kind:'library'},{...old,id:'missing',chatgptUrl:null}];
 await api.storage.local.set({summaryAttention:[old,...other]});
 const badge=[];
 api.action={setBadgeBackgroundColor:async()=>{},setBadgeText:async({text})=>badge.push(text)};
 const remaining=async()=>Array.from((await api.storage.local.get('summaryAttention')).summaryAttention,n=>n.id);
 for(const proof of [{...completedProof,status:'pending'},{...completedProof,conversationId:'other'},{...completedProof,assistantMessageId:null},completedProof]){
  ctx.verifySummaryIds=async ids=>{assert.deepEqual([...ids],[closedId]);return [proof];};
  await vm.runInContext('recheckClosedNotices()',ctx);
  assert.deepEqual(await remaining(),proof===completedProof?['failed','save','missing']:['old','failed','save','missing']);
 }
 assert.equal(badge.at(-1),'3');
});

test('a late close check cannot clear a replaced notice or another request in the same conversation',async()=>{
 const ctx=fixture().context,store=ctx.chrome.storage.local;
 const old={id:'check',at:1,kind:'sent',message:closedMessage,chatgptUrl:closedUrl,requestMessageId:'request-1'};
 const changed={...old,requestMessageId:'request-2'};
 await store.set({summaryAttention:[old]});
 ctx.verifySummaryIds=async()=>{
  await store.set({summaryAttention:[changed]});
  return [completedProof];
 };
 await ctx.recheckClosedNotices();
 assert.deepEqual((await store.get('summaryAttention')).summaryAttention,[changed]);
});

test('delayed Douyin source-change notification cannot cancel the current matching work',async()=>{
 const f=fixture();f.context.chrome.tabs.get=async id=>({id,url:'https://www.douyin.com/video/111'});
 vm.runInContext(`globalThis.modern={id:'modern',tabId:7,source:VidSiftPlatforms.identify('https://www.douyin.com/video/111'),controller:new AbortController(),cancelled:false};_videoWorkflow.tasks.set(7,modern);`,f.context);
 await f.dispatch({type:'VIDSIFT_SOURCE_CHANGED',url:'https://www.douyin.com/video/222'},{tab:{id:7}});
 await new Promise(setImmediate);
 assert.equal(vm.runInContext('modern.cancelled',f.context),false);
 f.context.chrome.tabs.get=async id=>({id,url:'https://www.douyin.com/video/222'});
 await f.dispatch({type:'VIDSIFT_SOURCE_CHANGED',url:'https://www.douyin.com/video/222'},{tab:{id:7}});
 await new Promise(setImmediate);
 assert.equal(vm.runInContext('modern.cancelled',f.context),true);
 assert.match(vm.runInContext('modern.cancelReason',f.context),/当前作品已改变/);
 assert.equal(vm.runInContext('_targetDiagnostics.get("modern").currentSourceKey',f.context),'douyin:222');
});

test('a configured single slot serializes two rapid videos and a closed queued source still sends once',async()=>{
 let release,reached,first=true;const gate=new Promise(r=>release=r),waiting=new Promise(r=>reached=r);
 const f=fixture({summaryLimits:{chatgpt:1,groq:1},pauseReady:()=>{if(first){first=false;reached();return gate;}}});
 const a=f.start({biliTabId:7});await waiting;const b=f.start({biliTabId:8,openerTabId:8});
 await new Promise(setImmediate);assert.equal(f.created.length,1);
 assert.match((await f.dispatch({type:'GET_TAB_TRANSCRIBE_STATUS',tabId:8})).statusText,/前面还有 1/);
 const queue=await f.dispatch({type:'GET_TAB_TRANSCRIBE_STATUS',tabId:99,includeQueue:true});assert.equal(queue.sourceTabId,7);assert.equal(queue.queueCount,2);
 assert.equal((await f.dispatch({type:'GET_TAB_TRANSCRIBE_STATUS',tabId:99})).active,false,'a different video must remain available for admission');
 f.closeTab(8);release();await Promise.all([a,b]);
 assert.equal(f.created.length,2);assert.equal(f.sent.filter(x=>x.msg.type==='VIDSIFT_CHATGPT_PREPARE_PROMPT').length,2);
});

test('Bilibili parts selected in one tab keep their own subtitle after the player switches during upload',{timeout:4000},async()=>{
 const f=fixture();
 const work=(part,cid)=>({platform:'bilibili',videoId:'BV123abc',part,cid,key:'bilibili:BV123abc:'+part,url:sourceUrl+'?p='+part,frameId:0});
 const first=work(1,101),second=work(2,102);
 let selected=first,release,reached;
 const uploading=new Promise(resolve=>reached=resolve),gate=new Promise(resolve=>release=resolve);
 const tabs=f.context.chrome.tabs,get=tabs.get,send=tabs.sendMessage;
 f.context.AbortSignal=AbortSignal;
 tabs.get=async id=>id===7?{id,url:selected.url,index:0,windowId:1}:get(id);
 f.context.VidSiftCurrentVideo={discover:async()=>({source:selected})};
 f.context.fetch=async address=>{
  const url=new URL(address);
  if(url.pathname.endsWith('/view'))return {json:async()=>({code:0,data:{bvid:first.videoId,aid:1,title:'original',pages:[{cid:101},{cid:102}]}})};
  if(url.pathname.endsWith('/v2'))return {json:async()=>({data:{subtitle:{subtitles:[{lan:'zh',subtitle_url:'https://fixture.invalid/'+url.searchParams.get('cid')}]}}})};
  return {json:async()=>({body:[{from:0,to:1,content:'subtitle'+url.pathname}]})};
 };
 tabs.sendMessage=async(id,msg)=>{
  if(msg.type==='VIDSIFT_CHATGPT_PREPARE_PROMPT'&&msg.source.cid===101){reached();await gate;}
  return send(id,msg);
 };
 function start(source){
  f.context.clickedWork=source;
  return vm.runInContext('startVideoSummary({openerTabId:7,sourceUrl:clickedWork.url,clickedSource:clickedWork},()=>{})',f.context);
 }
 const a=start(first);a.catch(()=>{});
 let b;
 try{
  await Promise.race([uploading,a]);
  selected=second;
  tabs.onUpdated.listeners.forEach(listener=>listener(7,{url:second.url}));
  b=start(second);b.catch(()=>{});
  await new Promise(setImmediate);
  assert.equal((await f.dispatch({type:'GET_TAB_TRANSCRIBE_STATUS',tabId:20})).sourceKey,first.key);
  assert.equal((await f.dispatch({type:'GET_TAB_TRANSCRIBE_STATUS',tabId:7,sourceKey:second.key})).queuePosition,2);
 }finally{release();await Promise.allSettled([a,b]);}
 await Promise.all([a,b]);
 assert.equal(f.sent.some(({msg})=>msg.type==='VIDSIFT_CANCEL_UPLOAD'),false);
 const uploads=f.sent.filter(({msg})=>msg.type==='VIDSIFT_CHATGPT_PREPARE_PROMPT');
 assert.deepEqual(uploads.map(({msg})=>[msg.source.cid,msg.file.content.split('\n').at(-1)]),[[101,'subtitle/101'],[102,'subtitle/102']]);
 assert.equal(vm.runInContext('_legacyGuard.tasks.size',f.context),0);
});

test('YouTube uses the selected video when the source tab has already navigated',async()=>{
 const f=fixture();
 const url='https://www.youtube.com/watch?v=abc123XYZ_0',next='https://www.youtube.com/watch?v=def456XYZ_0';
 const get=f.context.chrome.tabs.get;
 f.context.chrome.tabs.get=id=>id===7?Promise.resolve({id,url:next,index:0,windowId:1}):get(id);
 f.context.clickedUrl=url;
 await vm.runInContext(`
  const clickedSource=VidSiftPlatforms.identify(clickedUrl);
  _videoWorkflow.deps.client=()=>({
   resolve:async({url})=>({platform:'youtube',videoId:VidSiftPlatforms.identify(url).videoId,subtitle:{body:[{from:0,to:1,content:url}]}}),
   release:async()=>{},close(){}
  });
  startVideoSummary({openerTabId:7,sourceUrl:clickedUrl,clickedSource},()=>{});
 `,f.context);
 const uploads=f.sent.filter(({msg})=>msg.type==='VIDSIFT_CHATGPT_PREPARE_PROMPT');
 assert.equal(uploads.length,1);
 assert.equal(uploads[0].msg.source.videoId,'abc123XYZ_0');
 assert.equal(uploads[0].msg.file.content.split('\n').at(-1),url);
});

test('canceling a queued video skips only that item and lets the next video run',async()=>{
 let release,reached,first=true;const gate=new Promise(r=>release=r),waiting=new Promise(r=>reached=r);
 const f=fixture({summaryLimits:{chatgpt:1,groq:1},pauseReady:()=>{if(first){first=false;reached();return gate;}}});
 const a=f.start({biliTabId:7});await waiting;const b=f.start({biliTabId:8});const c=f.start({biliTabId:9});
 await new Promise(setImmediate);await f.dispatch({type:'CANCEL_VIDEO_TASK',tabId:8});release();
 const notes=await Promise.all([a,b,c]);assert.equal(notes[1].at(-1).type,'ERROR');assert.equal(notes[2].at(-1).type,'DONE');assert.equal(f.created.length,2);
});

test('Groq terminal failure is retained after workflow and summary queue release',async()=>{
 const f=fixture(),sourceUrl='https://www.douyin.com/video/123';
 f.context.chrome.tabs.get=async id=>({id,url:sourceUrl});
 f.context.chrome.scripting={executeScript:async()=>[{result:{url:sourceUrl,title:'test video',videoId:'123'}}]};
 vm.runInContext(`Object.assign(_videoWorkflow.deps,{
  client:()=>({resolve:async()=>({videoId:'123',duration:2700,localAudio:{id:'audio'}}),release:async()=>{},close(){}}),
  loadLocalMedia:async()=>null,saveLocalMedia:async()=>{},finishLocalMedia:async()=>{},
  transcribe:async(_audio,_data,notify)=>{notify('STATUS','正在压缩完整音频供 Groq 上传');throw new Error('Groq 压缩后仍超过24MB');}
 });`,f.context);
 const notes=[];
 f.context.recordNote=(type,text)=>notes.push({type,text});
 await assert.rejects(vm.runInContext(`startVideoSummary({sourceUrl:'${sourceUrl}',openerTabId:7,transcribeService:'groq'},recordNote)`,f.context),/超过24MB/);
 const state=await f.dispatch({type:'GET_TAB_TRANSCRIBE_STATUS',tabId:7});
 assert.equal(state.active,false);assert.equal(state.statusText,'Groq 压缩后仍超过24MB');
 assert.equal(state.queuePosition,undefined);assert.equal(vm.runInContext('_summaryQueue.length',f.context),0);
 assert.equal(notes.at(-1).type,'ERROR');assert.equal(f.created.length,0);
});

test('source cancellation after accepted submission never claims the summary was not sent',async()=>{
 const f=fixture();f.context.chrome.tabs.get=async id=>({id,url:'https://www.douyin.com/video/222'});
 vm.runInContext(`globalThis.modern={id:'submitted',tabId:7,source:VidSiftPlatforms.identify('https://www.douyin.com/video/111'),controller:new AbortController(),cancelled:false};_videoWorkflow.tasks.set(7,modern);globalThis.cancelledResult=waitForTarget(modern,20).catch(e=>e.message);`,f.context);
 assert.equal((await f.dispatch({type:'VIDSIFT_TARGET_SENT',taskId:'submitted'},{tab:{id:999}})).ok,false);
 assert.equal((await f.dispatch({type:'VIDSIFT_TARGET_SENT',taskId:'submitted'},{tab:{id:20}})).ok,true);
 await f.dispatch({type:'VIDSIFT_SOURCE_CHANGED',url:'https://www.douyin.com/video/222'},{tab:{id:7}});
 const message=await vm.runInContext('cancelledResult',f.context);assert.match(message,/总结已发送/);assert.doesNotMatch(message,/未.*发送/);assert.equal(vm.runInContext('modern.cancelled',f.context),true);
});

test('confirmed Douyin works in one feed stay separate when the source changes or has no visible player',async()=>{
 const f=fixture({summaryLimits:{chatgpt:1,groq:1}});
 const work=id=>({platform:'douyin',videoId:id,key:'douyin:'+id,url:'https://www.douyin.com/video/'+id,frameId:0,frameUrl:'https://www.douyin.com/follow'});
 const a=work('111'),b=work('222'),c=work('333');
 let player=a,release,reached;
 f.context.chrome.tabs.get=async id=>({id,url:id===7?a.frameUrl:'https://chatgpt.com/',index:0,windowId:1});
 f.context.chrome.scripting={executeScript:async request=>request.files?[]:[{frameId:0,result:request.args?{videoId:player?.videoId}:{...player,pageUrl:a.frameUrl,visiblePlayers:player?1:0}}]};
 f.context.holdTranscription=new Promise(resolve=>release=resolve);
 const transcribing=new Promise(resolve=>reached=resolve);
 f.context.transcribing=reached;
 vm.runInContext(`Object.assign(_videoWorkflow.deps,{
  client:()=>({resolve:async({url})=>{const videoId=url.split('/').at(-1);return {videoId,platform:'douyin',duration:60,localAudio:{videoId}};},release:async()=>{},close(){}}),
  loadLocalMedia:async()=>null,saveLocalMedia:async()=>{},finishLocalMedia:async()=>{},
  transcribe:async(_audio,{source})=>{if(source.videoId==='111'){transcribing();await holdTranscription;}return 'transcript for '+source.videoId;}
 });`,f.context);
 function start(source){
  f.context.clickedWork=source;
  return vm.runInContext('startVideoSummary({openerTabId:7,sourceUrl:clickedWork.url,clickedSource:clickedWork,clickedPageSource:{videoId:clickedWork.videoId}},()=>{})',f.context);
 }
 const first=start(a);
 first.catch(()=>{});
 await transcribing;
 let second,third;
 try{
  player=b;
  await f.dispatch({type:'VIDSIFT_SOURCE_CHANGED',url:b.url},{tab:{id:7}});
  assert.equal((await f.dispatch({type:'GET_TAB_TRANSCRIBE_STATUS',tabId:7,sourceKey:b.key})).active,false);
  second=start(b);second.catch(()=>{});
  await new Promise(setImmediate);
  assert.equal((await f.dispatch({type:'GET_TAB_TRANSCRIBE_STATUS',tabId:7,sourceKey:b.key})).queuePosition,2);
  await assert.rejects(start(b),/已有总结任务/);
  third=start(c);third.catch(()=>{});
  assert.equal((await f.dispatch({type:'CANCEL_VIDEO_TASK',tabId:7,sourceKey:c.key})).ok,true);
  assert.equal((await f.dispatch({type:'GET_TAB_TRANSCRIBE_STATUS',tabId:7,sourceKey:a.key})).active,true);
  assert.equal((await f.dispatch({type:'GET_TAB_TRANSCRIBE_STATUS',tabId:7,sourceKey:b.key})).active,true);
  player=null;
 }finally{
  release();await Promise.allSettled([first,second,third]);
 }
 await first;await second;
 await assert.rejects(third,/取消/);
 assert.deepEqual(f.sent.filter(x=>x.msg.type==='VIDSIFT_CHATGPT_PREPARE_PROMPT').map(({msg})=>[msg.source.videoId,msg.file.content]),[['111','transcript for 111'],['222','transcript for 222']]);
});
test('independent limits, failed middle job, live resize and queued cancellation',async()=>{
 const f=fixture(),run=source=>vm.runInContext(source,f.context);
 await new Promise(setImmediate);
 run(`globalThis.started=[];globalThis.finish={};globalThis.tasks=[];
 globalThis.launch=(name,id)=>{
  const task={id,tabId:id,taskKey:id};tasks.push(task);
  return withSummarySlot(name,task,()=>new Promise((resolve,reject)=>{
   started.push(id);finish[id]=ok=>ok?resolve(id):reject(Error('failed'));
  })).catch(e=>e.message);
 };
 globalThis.jobs=[1,2,3,4,5].map(id=>launch('chatgpt',id)).concat([6,7,8].map(id=>launch('groq',id)));`);
 await new Promise(setImmediate);
 assert.equal(run('started.join()'),'1,2,3,6,7');
 run('finish[2](false);finish[7](true)');
 await new Promise(setImmediate);
 assert.equal(run('started.join()'),'1,2,3,6,7,4,8');
 run('applySummaryLimits({chatgpt:1,groq:2});finish[3](true);tasks[4].cancelled=true;pumpSummaryTasks()');
 await new Promise(setImmediate);
 assert.equal(run('summarySlots.chatgpt.used'),2);
 run('for(const i of [1,4,6,8])finish[i](true)');
 const results=await run('Promise.all(jobs)');
 assert.match(results[4],/取消/);assert.equal(results[1],'failed');
 assert.equal(run('summarySlots.chatgpt.used+summarySlots.groq.used'),0);
});

test('failures are per task, batched privately, verification clears and temporary notices are session-only',async()=>{
 const f=fixture(),run=source=>vm.runInContext(source,f.context),api=f.context.chrome;
 const badges=[],desktop=[];
 api.action={setBadgeBackgroundColor:async()=>{},setBadgeText:async({text})=>badges.push(text)};
 api.permissions={contains:async()=>true};
 api.notifications={create:async(id,msg)=>desktop.push(msg),clear:async()=>{}};
 await run(`globalThis.sample={id:'abc',source:{url:'https://www.bilibili.com/video/BVabc?p=2&token=X',title:'private title'}};
 Promise.all([summaryNotice(sample,'unsent','token=hidden'),summaryNotice(sample,'unsent','same error'),
 summaryNotice({...sample,id:'abc2',tempChat:true},'sent','已发送'),summaryNotice({...sample,id:'abc3'},'verify','需验证')])`);
 assert.equal(badges.at(-1),'3');
 const data=await api.storage.local.get('summaryAttention');
 assert.equal(data.summaryAttention.length,1);
 assert.doesNotMatch(JSON.stringify(data),/hidden|token=X/);
 await run("clearSummaryNotice('abc3','verify')");
 await new Promise(resolve=>setTimeout(resolve,1750));
 assert.equal(desktop.length,1);
 assert.match(desktop[0].message,/2 个/);assert.doesNotMatch(JSON.stringify(desktop),/private title|BVabc/);
 assert.equal((await f.dispatch({type:'SUMMARY_DISMISS',id:'abc'},{id:'evil',url:'https://evil.test'})),undefined);
 assert.equal(badges.at(-1),'2');
 await run("clearSummaryNotice('abc');clearSummaryNotice('abc2')");
 assert.equal(badges.at(-1),'');
});
