'use strict';
(()=>{
  const page=location.hash==='#tasks';
  if(page)document.documentElement.classList.add('task-page');
  const panel=document.getElementById('tasks'), rows=document.getElementById('taskRows');
  const error=document.getElementById('taskError'), enable=document.getElementById('taskNotify');
  const toggle=document.getElementById('taskToggle');
  function showProgress(expanded){
    toggle.setAttribute('aria-expanded',String(expanded));
    toggle.textContent=expanded?'收起进行中的任务':'展开进行中的任务';
    rows.classList.toggle('show-progress',expanded);
  }
  toggle.onclick=()=>showProgress(toggle.getAttribute('aria-expanded')!=='true');
  const permission={permissions:['notifications']};
  const labels={active:'处理中',verify:'等待验证',unsent:'未发送',unknown:'发送状态待核实',sent:'已发送 · 请检查结果',library:'书库待保存'};
  const platforms={bilibili:'B站',youtube:'YouTube',douyin:'抖音'};
  let revision=0,previous='',busy=false;
  function button(row,text,fn){
    const b=document.createElement('button');
    b.type='button';b.textContent=text;
    b.onclick=async()=>{
      if(busy)return;
      busy=true;b.disabled=true;error.textContent='';
      try{await fn();}catch(e){error.textContent=e.message;}
      finally{busy=false;b.disabled=false;void refresh();}
    };
    row.append(b);
  }
  async function request(type,id){
    const data=await chrome.runtime.sendMessage({type,id});
    if(!data?.ok)throw Error(data?.error||'无法读取视频总结任务，请重新打开扩展。');
    return data;
  }
  async function openChat(item){
    const tab=await chrome.tabs.get(item.tab).catch(()=>null);
    if(tab&&/^https:\/\/(chatgpt\.com|chat\.openai\.com)\//.test(tab.url)&&
       (!item.chatgptUrl||tab.url.split(/[?#]/)[0]===item.chatgptUrl)){
      await chrome.tabs.update(tab.id,{active:true});
      await chrome.windows.update(tab.windowId,{focused:true});
    }else if(item.chatgptUrl)await chrome.tabs.create({url:item.chatgptUrl});
    else throw Error('原目标页已关闭或已离开，请在 ChatGPT 历史中核对，避免重复发送。');
  }
  function makeRow(item){
    const row=document.createElement('li'),title=document.createElement('strong'),info=document.createElement('small'),detail=document.createElement('p');
    if(item.kind!=='active')row.className='attention';
    title.textContent=item.title;
    info.textContent=[platforms[item.platform],new Date(item.at).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}),labels[item.kind]].filter(Boolean).join(' · ');
    detail.textContent=item.message+(item.kind==='unknown'?' 请先核对原对话，避免重复发送。':'');
    row.append(title,info,detail);
    if(item.tab||item.chatgptUrl)button(row,item.kind==='verify'?'去验证':'查看目标页',()=>openChat(item));
    if(item.kind==='unsent'&&item.videoUrl)button(row,'打开原视频',()=>chrome.tabs.create({url:item.videoUrl}));
    if(item.kind==='library'&&item.recordId)button(row,'仅重试保存',()=>request('SUMMARY_SAVE',item.id));
    if(item.kind==='library'||/Groq|设置/.test(item.message))button(row,'打开设置',()=>chrome.runtime.openOptionsPage());
    if(item.kind!=='active')button(row,'忽略',()=>request('SUMMARY_DISMISS',item.id));
    return row;
  }
  async function refresh(){
    if(busy)return;
    const n=++revision;
    try{
      const data=await request('SUMMARY_LIST');
      if(n!==revision||busy)return;
      const key=JSON.stringify(data);
      if(previous!==key){
        previous=key;
        const items=[...data.notices,...data.active];
        panel.hidden=!items.length&&!page;
        document.getElementById('taskHeading').textContent=items.length?'任务列表 · '+data.notices.length+' 待处理 · '+data.active.length+' 进行中':'暂无待处理或进行中的任务';
        toggle.hidden=page||!data.active.length;
        if(!data.active.length)showProgress(false);
        const focused=rows.contains(document.activeElement)?document.activeElement:null;
        const id=focused?.closest('li')?.dataset.taskId;
        const next=items.map(item=>{
          const row=makeRow(item);
          row.dataset.taskId=item.id;
          return row;
        });
        rows.replaceChildren(...next);
        if(focused){
          const same=next.find(row=>row.dataset.taskId===id);
          const button=[...(same?.querySelectorAll('button')||[])].find(b=>b.textContent===focused.textContent);
          const fallback=toggle.hidden?document.getElementById('taskHeading'):toggle;
          (button||fallback).focus({preventScroll:true});
        }
      }
      enable.hidden=await chrome.permissions.contains(permission);
    }catch(e){panel.hidden=false;error.textContent=e.message;}
  }
  enable.onclick=async()=>{
    try{enable.hidden=await chrome.permissions.request(permission);}
    catch{enable.hidden=false;}
    error.textContent=enable.hidden?'':'桌面通知未授权，角标和任务列表仍可用。';
  };
  const updates=chrome.runtime.connect({name:'summary-view'});
  updates.onMessage.addListener(()=>void refresh());
  updates.onDisconnect.addListener(()=>{
    panel.hidden=false;
    error.textContent='扩展后台连接已断开，请重新打开任务列表。';
  });
  void refresh();
})();
