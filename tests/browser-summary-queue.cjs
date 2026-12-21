// Real MV3 worker/tabs, single-slot and parallel generation; Bilibili/ChatGPT APIs are synthetic.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {chromium}=require('playwright');
const root=process.env.VIDSIFT_EXTENSION_ROOT||path.resolve(__dirname,'..'),art=process.env.VIDSIFT_QUEUE_EVIDENCE||path.join(root,'.task-artifacts','summary-queue-browser');fs.mkdirSync(art,{recursive:true});
const profile=fs.mkdtempSync(path.join(art,'profile-')),id='kggdkncbamdlhhihfkeldbbkppkgihad';
const library=process.env.VIDSIFT_LIBRARY_ROOT,receiver=library&&fs.mkdtempSync(path.join(art,'receiver-'));
if(receiver){
 fs.cpSync(library,receiver,{recursive:true});
 const manifestPath=path.join(receiver,'manifest.json'),manifest=JSON.parse(fs.readFileSync(manifestPath,'utf8'));
 manifest.permissions=manifest.permissions.filter(permission=>permission!=='nativeMessaging');
 fs.writeFileSync(manifestPath,JSON.stringify(manifest));
}
const report={owner:'parallel-summary',profile,syntheticAPI:true,dailyProfileUsed:false,checks:[]};
fs.writeFileSync(path.join(art,'resource.json'),JSON.stringify({owner:report.owner,profile,purpose:'close source and queue generation acceptance',cleanup:'close context and remove this exact profile'},null,2));
let context,control,worker;const conversations=new Map(),finished=new Set(),failed=new Set();let sends=0;
async function until(fn,timeout=30000){const end=Date.now()+timeout;while(Date.now()<end){await syncSite();if(await fn())return;await new Promise(r=>setTimeout(r,100));}throw Error('acceptance timeout');}
const html=`<!doctype html><title>Queue fixture</title><form><div id="prompt-textarea" contenteditable="true"></div><input type="file" multiple><button type="button" data-testid="send-button">Send</button></form><script>
const cid=crypto.randomUUID();document.querySelector('input').onchange=event=>{for(const file of event.target.files){const tile=document.createElement('div');tile.className='file-tile';tile.setAttribute('role','group');tile.setAttribute('aria-label',file.name);tile.textContent=file.name;document.querySelector('form').append(tile);}};
document.querySelector('button').onclick=async()=>{const text=document.querySelector('#prompt-textarea').innerText;await fetch('/backend-api/f/conversation',{method:'POST',body:JSON.stringify({conversation_id:cid,messages:[{id:crypto.randomUUID(),author:{role:'user'},content:{parts:[text]}}]})});document.querySelector('#prompt-textarea').textContent='';history.replaceState({},'','/c/'+cid);};</script>`;
// Chrome can start background tabs before Playwright attaches its network route.
// Keep every synthetic request in the fixture service worker, including parallel POSTs.
const fixtureWorker=`
let sends=0;const conversations=new Map(),finished=new Set(),failed=new Set();
self.addEventListener('install',e=>e.waitUntil(self.skipWaiting()));
self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));
self.addEventListener('fetch',event=>event.respondWith(fixtureResponse(event)));
async function fixtureResponse(event){
  const url=new URL(event.request.url);
  if(event.request.mode==='navigate')return new Response(${JSON.stringify(html)},{headers:{'Content-Type':'text/html'}});
  if(url.pathname==='/api/auth/session')return Response.json({accessToken:'synthetic'});
  if(url.pathname==='/backend-api/f/conversation'){
   const body=await event.request.json();sends++;conversations.set(body.conversation_id,{message:body.messages[0],created:Date.now()/1000});
   return Response.json({conversation_id:body.conversation_id});
  }
  const cid=url.pathname.split('/').at(-1),conversation=conversations.get(cid);
  if(conversation){
   if(event.request.method==='PATCH')return Response.json({ok:true});
   return Response.json({conversation_id:cid,title:'Fixture title already generated',create_time:conversation.created,mapping:{user:{message:conversation.message},reply:{parent:'user',message:{id:'reply-'+cid,author:{role:'assistant'},status:failed.has(cid)?'failed':finished.has(cid)?'finished_successfully':'in_progress',end_turn:finished.has(cid),content:{content_type:'text',parts:['A synthetic completed summary']}}}}});
  }

  return new Response('',{status:404});
}
`;
let site;
async function syncSite(){
 if(!site)return;
 const state=await site.evaluate(([success,errors])=>{
   for(const id of success)finished.add(id);
   for(const id of errors)failed.add(id);
   return {count:sends,ids:[...conversations.keys()]};
 },[[...finished],[...failed]]);
 sends=report.sends=state.count;
 for(const id of state.ids)conversations.set(id,true);
}
(async()=>{try{
 const extensions=receiver?[root,receiver].join(','):root;
 context=await chromium.launchPersistentContext(profile,{headless:true,executablePath:process.env.VIDSIFT_BROWSER_EXE||'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',args:['--disable-extensions-except='+extensions,'--load-extension='+extensions]});
 await context.route('https://www.bilibili.com/**',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><title>Source</title>'}));
 await context.route('https://chatgpt.com/**',async route=>{
  const url=new URL(route.request().url());
  if(url.pathname==='/fixture-worker.js')return route.fulfill({contentType:'application/javascript',body:fixtureWorker});
  // Requests from the extension's isolated world can bypass the page worker.
  if(site&&(url.pathname.startsWith('/api/')||url.pathname.startsWith('/backend-api/'))){
   const result=await site.evaluate(async request=>{
    const response=await fixtureResponse({request:new Request(request.url,{method:request.method,body:request.body??undefined})});
    return {status:response.status,body:await response.text()};
   },{url:url.href,method:route.request().method(),body:route.request().postData()});
   return route.fulfill({...result,contentType:'application/json'});
  }
  return route.fulfill({contentType:'text/html',body:html});
 });
 const warm=await context.newPage();await warm.goto('https://chatgpt.com/');await warm.evaluate(async()=>{await navigator.serviceWorker.register('/fixture-worker.js');await navigator.serviceWorker.ready;});await warm.close();
 site=context.serviceWorkers().find(w=>w.url().includes('fixture-worker.js'));assert(site);
 control=await context.newPage();await control.goto('chrome-extension://'+id+'/popup.html');
 await until(()=>context.serviceWorkers().some(w=>w.url().includes(id)));
 worker=context.serviceWorkers().find(w=>w.url().includes(id));
 let libraryId;
 if(receiver){
  await until(()=>context.serviceWorkers().some(w=>!w.url().includes(id)));
  libraryId=new URL(context.serviceWorkers().find(w=>!w.url().includes(id)).url()).hostname;
 }
 await worker.evaluate(libraryEnabled=>{
  const realFetch=fetch;globalThis.fetch=async(url,options)=>{
   const u=new URL(url);if(u.hostname==='api.bilibili.com'){
    if(u.pathname.endsWith('/view')){if(options?.credentials!=='include')throw Error('redundant library cover fetch must not be required');const bvid=u.searchParams.get('bvid');return new Response(JSON.stringify({code:0,data:{bvid,aid:1,cid:2,pic:'http://i1.hdslb.com/'+bvid+'.jpg',title:'Fixture '+bvid,duration:10,pages:[{cid:2,duration:10}]}}));}
    return new Response(JSON.stringify({data:{subtitle:{subtitles:[{lan:'zh',subtitle_url:'https://fixture.test/subtitle'}]}}}));
   }
   if(u.hostname==='fixture.test')return new Response(JSON.stringify({body:[{from:0,to:1,content:'Synthetic complete subtitle'}]}));
   if(u.hostname==='i1.hdslb.com')return new Response(null,{status:404});
   return realFetch(url,options);
  };
  globalThis.libraryRegistrations=[];const register=_videoLibrary.register.bind(_videoLibrary);_videoLibrary.register=async task=>{libraryRegistrations.push(task);return register(task);};
  if(!libraryEnabled)_videoLibrary.drain=async id=>_videoLibrary.mutate(s=>{s.pending=s.pending.filter(r=>r.id!==id);});
 },!!receiver);
 await control.evaluate(extensionId=>chrome.storage.local.set({videoLibrarySettings:{enabled:true,reminderEnabled:false,extensionId},summaryLimits:{chatgpt:1,groq:1},customPrompt:'Summarize this synthetic test subtitle.'}),libraryId);
 const a=await context.newPage(),b=await context.newPage(),c=await context.newPage();await a.goto('https://www.bilibili.com/video/BVtest00000A');await b.goto('https://www.bilibili.com/video/BVtest00000B');await c.goto('https://www.bilibili.com/video/BVtest00000C');
 await control.evaluate(async()=>{
  window.notes=[];window.ports=[];const tabs=(await chrome.tabs.query({})).filter(t=>t.url?.includes('/video/BVtest'));
  for(const tab of tabs){const p=chrome.runtime.connect({name:'vidsift-video'});ports.push(p);p.onMessage.addListener(m=>notes.push({source:tab.id,...m}));p.postMessage({type:'START_VIDEO_TASK',sourceUrl:tab.url,openerTabId:tab.id,source:{},bgOpen:true,tempChat:false,screenshotSettings:{enabled:false}});}
 });
 await until(()=>control.evaluate(()=>notes.filter(note=>note.type==='ACCEPTED').length===3));
 await a.close();await c.close();
 await until(()=>sends===1);await new Promise(r=>setTimeout(r,1200));await syncSite();
 assert.equal(sends,1,'second job must wait beyond send acknowledgement and generated title');
 assert.equal(await worker.evaluate(()=>_summaryQueue.length),3);
 assert.deepEqual((await control.evaluate(()=>chrome.tabs.query({}))).filter(t=>t.url?.includes('/video/BVtest')).map(t=>t.url.split('/').at(-1)),['BVtest00000B']);
 report.checks.push('first and third source tabs closed after acceptance; first summary sends once','later summaries remain queued while first has generated title but unfinished response');
 failed.add([...conversations.keys()][0]);await until(()=>sends===2);assert.equal(sends,2);
 finished.add([...conversations.keys()][1]);await until(()=>sends===3);
 for(const cid of conversations.keys())finished.add(cid);
 await until(()=>worker.evaluate(()=>_summaryQueue.length===0));
 const notes=await control.evaluate(()=>window.notes);assert.equal(notes.filter(n=>n.type==='ERROR').length,1,JSON.stringify(notes));assert.match(notes.find(n=>n.type==='ERROR').text,/生成失败/);assert.equal(notes.filter(n=>n.type==='DONE').length,2);assert.equal(notes.filter(n=>n.type==='ACCEPTED').length,3);
 assert.equal(b.isClosed(),false);
 const registered=await worker.evaluate(()=>libraryRegistrations);assert.equal(registered.length,3);for(const task of registered)assert.equal(task.source.coverUrl,'https://i1.hdslb.com/'+task.source.videoId+'.jpg@640w_360h_1c.jpg');
 report.checks.push('explicit first generation failure releases second job without resend','second generation completes with source open and releases third job','all three summaries retain the matching normalized cover at library registration');
 if(libraryId){
  for(const [index,visit] of [false,true].entries()){
   const source=await context.newPage();await source.goto('https://www.bilibili.com/video/BVcollect00'+index);
   await source.bringToFront();
   await control.evaluate(async sourceUrl=>{
    const tab=(await chrome.tabs.query({})).find(candidate=>candidate.url===sourceUrl);
    const port=chrome.runtime.connect({name:'vidsift-video'});
    ports.push(port);port.onMessage.addListener(message=>notes.push({source:tab.id,...message}));
    port.postMessage({type:'START_VIDEO_TASK',sourceUrl,openerTabId:tab.id,collect:true,bgOpen:false,tempChat:true,screenshotSettings:{enabled:false}});
   },source.url());
   await until(()=>sends===index+4);
   const conversationId=[...conversations.keys()].at(-1),chatgptUrl='https://chatgpt.com/c/'+conversationId;
   const read=()=>control.evaluate(({libraryId,chatgptUrl})=>chrome.runtime.sendMessage(libraryId,{type:'ZHIXING_VIDSIFT_SUMMARY_CONTEXT',version:1,chatgptUrl,limit:10}),{libraryId,chatgptUrl});
   const tabs=()=>control.evaluate(()=>chrome.tabs.query({}));
   await until(async()=> (await tabs()).some(tab=>tab.url===chatgptUrl));
   assert.equal((await tabs()).find(tab=>tab.active).url,source.url());
   assert.equal((await read()).code,'NOT_FOUND','unfinished collection must not appear in the library');
   if(visit){
    const page=context.pages().find(candidate=>candidate.url()===chatgptUrl);assert(page);
    await page.bringToFront();await source.bringToFront();
   }
   finished.add(conversationId);
   await until(()=>worker.evaluate(()=>_summaryQueue.length===0));
   const saved=await read();
   assert.equal(saved.ok,true,'completed collection is stored under its real conversation ID: '+JSON.stringify(saved));
   assert.equal((await tabs()).some(tab=>tab.url===chatgptUrl),visit,'preserve any collection tab the user activated');
   assert.equal((await tabs()).find(tab=>tab.active).url,source.url());
  }
  report.checks.push('collection uses a normal ChatGPT conversation without stealing focus; durable library record appears only after completion; untouched tab closes and a visited tab stays');
 }
 if(!libraryId){
  await until(()=>control.locator('#taskRows .attention').count().then(n=>n===1));
  await control.getByRole('button',{name:'忽略'}).first().click();
  await until(()=>worker.evaluate(async()=>!(await chrome.action.getBadgeText({}))));
  await control.evaluate(()=>chrome.storage.local.remove('summaryLimits'));
  const options=await context.newPage();
  await options.goto('chrome-extension://'+id+'/options.html');
  await options.waitForFunction(()=>!document.querySelector('#desktopToggle').disabled);
  assert.equal(await options.inputValue('#summaryLimit'),'3');
  assert.equal(await options.inputValue('#groqLimit'),'2');
  const sources=[];
  for(const suffix of ['D','E','F','G']){
   const source=await context.newPage();sources.push(source);
   await source.goto('https://www.bilibili.com/video/BVtest00000'+suffix);
   await control.evaluate(async url=>{
    const tab=(await chrome.tabs.query({})).find(t=>t.url===url);
    const port=chrome.runtime.connect({name:'vidsift-video'});ports.push(port);
    port.onMessage.addListener(m=>notes.push({source:tab.id,...m}));
    port.postMessage({type:'START_VIDEO_TASK',sourceUrl:url,openerTabId:tab.id,source:{},bgOpen:true});
   },source.url());
  }
  await until(()=>control.evaluate(()=>notes.filter(n=>n.type==='ACCEPTED').length===7));
  for(const source of sources)await source.close();
  await until(()=>sends>=6,60000);
  await new Promise(r=>setTimeout(r,900));await syncSite();
  assert.equal(sends,6);
  assert.equal(await worker.evaluate(()=>summarySlots.chatgpt.used),3);
  const batch=[...conversations.keys()].slice(3);
  failed.add(batch[1]);
  await until(()=>sends>=7,60000);
  assert.equal(await worker.evaluate(()=>chrome.action.getBadgeText({})),'1');
  await control.reload();
  await until(()=>control.locator('#taskRows .attention').count().then(n=>n===1));
  assert.match(await control.locator('#taskRows .attention').innerText(),/已发送/);
  assert.equal(await control.locator('#taskRows li').count(),4);
  const tasks=await context.newPage();await tasks.goto('chrome-extension://'+id+'/popup.html#tasks');
  await tasks.locator('#taskRows .attention').waitFor();
  await tasks.screenshot({path:path.join(art,'tasks.png')});
  const selectedUrl='https://chatgpt.com/c/'+batch[1];
  await tasks.getByRole('button',{name:'查看目标页'}).first().click();
  await until(()=>worker.evaluate(async url=>(await chrome.tabs.query({active:true})).some(t=>t.url===url),selectedUrl));
  await tasks.bringToFront();
  await tasks.getByRole('button',{name:'忽略'}).click();
  await until(()=>worker.evaluate(async()=>!(await chrome.action.getBadgeText({}))));
  for(const cid of conversations.keys())if(!failed.has(cid))finished.add(cid);
  await until(()=>worker.evaluate(()=>_summaryQueue.length===0));
  assert.equal(sends,7);
  await options.fill('#summaryLimit','4');await options.fill('#groqLimit','1');
  await options.getByRole('button',{name:'保存并发数'}).click();
  await until(()=>worker.evaluate(()=>summarySlots.chatgpt.limit===4&&summarySlots.groq.limit===1));
  await options.reload();
  await options.waitForFunction(()=>document.querySelector('#summaryLimit').value==='4'&&document.querySelector('#groqLimit').value==='1');
  const retryId=crypto.randomUUID();
  await worker.evaluate(async id=>{
   const url='https://chatgpt.com/c/'+id,source={url:'https://www.bilibili.com/video/BVtest00000H',title:'待保存测试'};
   await _videoLibrary.mutate(s=>s.pending.push(VidSiftVideoLibrary.makeRecord(source,url)));
   await summaryNotice({id:'save-only',source},'library','保存失败',{recordId:id,chatgptUrl:url});
  },retryId);
  await tasks.getByRole('button',{name:'仅重试保存'}).click();
  await until(()=>worker.evaluate(async()=>!(await chrome.action.getBadgeText({}))));
  assert.equal(sends,7);
  assert.equal(await worker.evaluate(async id=>(await _videoLibrary.read()).pending.some(t=>t.id===id),retryId),false);
  report.checks.push('failed target opens its own conversation; retry of a pending library record sends no chat request');
  report.checks.push('three concurrent generations by default; fourth replaces a failed middle job; one badge and task across popup reopen; dismiss clears badge; independent settings persist');
  const lastSource=await context.newPage();
  await lastSource.goto('https://www.bilibili.com/video/BVtest00000J');
  await control.evaluate(async url=>{
   const tab=(await chrome.tabs.query({})).find(t=>t.url===url);
   const port=chrome.runtime.connect({name:'vidsift-video'});
   window.lastNotes=[];port.onMessage.addListener(m=>lastNotes.push(m));window.lastPort=port;
   port.postMessage({type:'START_VIDEO_TASK',sourceUrl:url,openerTabId:tab.id,bgOpen:true,tempChat:false,screenshotSettings:{enabled:false}});
  },lastSource.url());
  await until(()=>sends===8);
  const lastId=[...conversations.keys()].at(-1),lastUrl='https://chatgpt.com/c/'+lastId;
  await until(()=>worker.evaluate(url=>_summaryQueue.some(j=>j.task.chatgptUrl===url&&j.task.requestMessageId),lastUrl));
  const target=context.pages().find(p=>p.url()===lastUrl);assert(target);
  await target.close();
  await until(()=>worker.evaluate(()=>_summaryQueue.some(j=>j.task.statusText?.includes('正在核对'))&&_summaryReader!==null));
  finished.add(lastId);
  await until(()=>control.evaluate(()=>lastNotes.some(m=>m.type==='DONE')));
  assert.equal(await control.evaluate(()=>lastNotes.some(m=>m.type==='ERROR')),false);
  assert.equal(await worker.evaluate(async()=>chrome.action.getBadgeText({})),'');
  report.checks.push('closing a submitted ChatGPT tab still confirms its own completed reply without resend or badge');
  await worker.evaluate(async chatgptUrl=>{
   const item={id:'old-version',kind:'sent',temporary:false,at:Date.now(),title:'old task',chatgptUrl,message:'目标页面已关闭，无法确认生成结果，请勿重复发送'};
   await chrome.storage.local.set({summaryAttention:[item]});
   await paintBadge(1);
  },lastUrl);
  await tasks.reload();
  await until(()=>worker.evaluate(async()=>!(await readNotices()).length&&!(await chrome.action.getBadgeText({}))));
  assert.equal(sends,8);
  assert.equal(await control.evaluate(async()=>(await chrome.storage.local.get('customPrompt')).customPrompt),'Summarize this synthetic test subtitle.');
  report.checks.push('opening the task list reconciles a 5.16.0 closed-page notice, keeps the prompt and sends nothing');
 }
 report.passed=true;
}catch(error){report.diagnostics=await worker?.evaluate(async()=>(await chrome.storage.local.get('vidsiftTaskDiagnostics')).vidsiftTaskDiagnostics?.tasks.map(t=>[t.videoId,t.events.map(e=>e.stage)])).catch(()=>null);report.notifications=await control?.evaluate(()=>window.notes).catch(()=>[]);report.targets=await control?.evaluate(()=>chrome.tabs.query({})).then(tabs=>tabs.map(t=>({id:t.id,url:t.url,title:t.title}))).catch(()=>[]);report.queue=await worker?.evaluate(()=>_summaryQueue.map(j=>({id:j.task?.id,status:j.task?.statusText,cancelled:j.task?.cancelled}))).catch(()=>[]);report.library=await worker?.evaluate(()=>_videoLibrary.status()).catch(()=>null);report.error=error.stack;process.exitCode=1;}finally{
 if(context)await context.close();report.contextClosed=true;
 for(const item of [profile,receiver].filter(Boolean)){assert(path.resolve(item).startsWith(path.resolve(art)+path.sep));fs.rmSync(item,{recursive:true,force:true});}
 report.profileRemoved=!fs.existsSync(profile);report.receiverRemoved=!receiver||!fs.existsSync(receiver);
 fs.writeFileSync(path.join(art,'receipt.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
}})();
