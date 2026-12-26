// An action popup sizes itself from its contents before it has a stable viewport.
if (chrome.extension?.getViews?.({type:'popup'}).includes(window)) {
  document.documentElement.classList.add('toolbar-popup');
}

let isRunning = false;
let canClose = false;
let cachedVideoInfo = null;  // { bvid, aid, cid }
let cachedHasSubtitle = null; // true/false/null (null = not checked yet)
let transcribeService = 'groq'; // 'aistudio' | 'selfhosted' | 'local'
let localModel = null;
let localDevice = null;
let douyinLocalSettings = null;
let groqSettings = null;
let activeTranscribeTask = null;
let statusTabId = null;
let viewingTaskTarget = false;
let currentPlatform = 'bilibili';
let sourceTabSnapshot = null;
let sourceDiscoverySnapshot = null;
let screenshotSettings = ScreenshotSettings.normalize();
let audioSettings = AudioSettings.normalize();
const screenshotCheckbox = document.getElementById('screenshotCheckbox');
const screenshotLabel = document.getElementById('screenshotLabel');
const cancelBtn = document.getElementById('cancelBtn');
const popupDiagnosticId='popup_'+Date.now()+'_'+Math.random().toString(36).slice(2);
function popupDiagnostic(taskId,stage,details={},sourceTabId,sourceUrl){try{Promise.resolve(chrome.runtime.sendMessage({type:['popup.opened','popup.clicked','popup.source'].includes(stage)?'VIDSIFT_DIAGNOSTIC_START':'VIDSIFT_DIAGNOSTIC',taskId,stage,details,sourceTabId,sourceUrl})).catch(()=>{});}catch{}}
globalThis.VidSiftErrors?.setTask(popupDiagnosticId);
popupDiagnostic(popupDiagnosticId,'popup.opened');
document.getElementById('optionsBtn').addEventListener('click', () => chrome.runtime.openOptionsPage());
screenshotCheckbox.addEventListener('change', async () => {
 screenshotSettings = {...screenshotSettings, enabled:screenshotCheckbox.checked};
 screenshotLabel.textContent = screenshotCheckbox.checked ? '图片提取·开' : '图片提取·关';
 await chrome.storage.local.set({screenshotSettings}); updateUI();
});
cancelBtn.addEventListener('click', async () => {
 const [tab] = await chrome.tabs.query({active:true,currentWindow:true});
 const result = await chrome.runtime.sendMessage({type:'CANCEL_VIDEO_TASK',tabId:activeTranscribeTask?.cancelTabId??statusTabId??tab.id,sourceKey:activeTranscribeTask?.sourceKey??sourceDiscoverySnapshot?.source?.key});
 setStatus(result.ok ? '已请求取消当前视频任务' : '当前没有可取消的视频任务');
});

// DOM
const runBtn = document.getElementById('runBtn');
const collectBtn = document.getElementById('collectBtn');
const errorBox = document.getElementById('errorBox');
const statusText = document.getElementById('statusText');
const tempChatCheckbox = document.getElementById('tempChatCheckbox');
const forceAIStudioCheckbox = document.getElementById('forceAIStudioCheckbox');
const forceAIStudioLabel = document.getElementById('forceAIStudioLabel');
const forceAIStudioLabelText = document.getElementById('forceAIStudioLabelText');
const bgOpenCheckbox = document.getElementById('bgOpenCheckbox');

// Restore checkbox state from localStorage (synchronous, no flicker)
tempChatCheckbox.checked = localStorage.getItem('tempChat') === 'true';
document.getElementById('tempChatLabel').textContent=tempChatCheckbox.checked?'临时聊天·开':'临时聊天·关';
forceAIStudioCheckbox.checked = localStorage.getItem('forceAIStudio') === 'true';
bgOpenCheckbox.checked = localStorage.getItem('bgOpen') === 'true';
document.getElementById('bgOpenLabel').textContent=bgOpenCheckbox.checked?'GPT 后台打开·开':'GPT 后台打开·关';

// Save checkbox state on change
tempChatCheckbox.addEventListener('change', () => {
  localStorage.setItem('tempChat', tempChatCheckbox.checked);
  document.getElementById('tempChatLabel').textContent=tempChatCheckbox.checked?'临时聊天·开':'临时聊天·关';
});

// 根据 transcribeService 和字幕状态更新按钮文案与复选框文案
function updateUI() {
  collectBtn.disabled = runBtn.disabled || isRunning;
  const forceName = currentPlatform !== 'bilibili' || screenshotCheckbox.checked ? '始终使用音频处理'
    : transcribeService === 'selfhosted' ? '始终音频转写'
    : transcribeService === 'local' ? '始终本地推理'
    : transcribeService === 'groq' ? '始终用 Groq 转写' : '始终使用 AI Studio';
  forceAIStudioLabelText.textContent = forceName + (forceAIStudioCheckbox.checked ? '·开' : '·关');
  if (activeTranscribeTask?.active) {
    runBtn.textContent = '视频处理进行中';
    return;
  }
  if (runBtn.disabled) return;
  if (currentPlatform !== 'bilibili' || screenshotCheckbox.checked) {
   runBtn.textContent = screenshotCheckbox.checked ? '提取内容与图片并发送' : '提取字幕或音频并发送';
   return;
  }
  const noSubtitle = cachedHasSubtitle === false;
  const forceChecked = forceAIStudioCheckbox.checked;

  if (transcribeService === 'selfhosted') {
    // 自建服务场景
    if (noSubtitle || forceChecked) {
      runBtn.textContent = '音频转写并发送到ChatGPT';
    } else {
      runBtn.textContent = '发送字幕到 ChatGPT';
    }
  } else if (transcribeService === 'local') {
    // 本地推理场景
    if (noSubtitle || forceChecked) {
      runBtn.textContent = '本地推理并发送到 ChatGPT';
    } else {
      runBtn.textContent = '发送字幕到 ChatGPT';
    }
  } else if (transcribeService === 'groq') {
    runBtn.textContent = noSubtitle || forceChecked ? 'Groq 转写并发送到 ChatGPT' : '发送字幕到 ChatGPT';
  } else {
    // 用户显式选择 AI Studio
    if (noSubtitle || forceChecked) {
      runBtn.textContent = '转写音频并交给 ChatGPT 整理';
    } else {
      runBtn.textContent = '发送字幕到 ChatGPT';
    }
  }
}

forceAIStudioCheckbox.addEventListener('change', () => {
  localStorage.setItem('forceAIStudio', forceAIStudioCheckbox.checked);
  updateUI();
});

bgOpenCheckbox.addEventListener('change', () => {
  localStorage.setItem('bgOpen', bgOpenCheckbox.checked);
  document.getElementById('bgOpenLabel').textContent=bgOpenCheckbox.checked?'GPT 后台打开·开':'GPT 后台打开·关';
});

// Set initial UI based on restored checkbox state
updateUI();



// Show/hide error
function showError(msg) {
  globalThis.VidSiftErrors?.report(msg,{component:'popup'});
  errorBox.textContent = msg;
  errorBox.classList.add('show');
}

function hideError() {
  errorBox.classList.remove('show');
}

function setStatus(msg) {
  statusText.textContent = msg + (canClose ? '（可关闭此窗口）' : '');
}

async function getActiveTranscribeTask(tabId) {
  statusTabId = tabId;
  try {
    const result = await chrome.runtime.sendMessage({ type: 'GET_TAB_TRANSCRIBE_STATUS', tabId, sourceKey: sourceDiscoverySnapshot?.source?.key, includeQueue: !currentPlatform });
    if (!result) throw new Error('扩展后台未响应，请在扩展管理页重新加载知行视频总结');
    return result;
  } catch (e) {
    throw new Error(`无法连接扩展后台：${e.message}`);
  }
}

function applyActiveTranscribeTask(task) {
  activeTranscribeTask = task?.active ? task : null;
  cancelBtn.style.display = activeTranscribeTask?.active ? '' : 'none';
  if (activeTranscribeTask) {
    runBtn.disabled = true;
    setStatus(activeTranscribeTask.statusText || '当前页面已有音频转写任务进行中，请等待完成后再试。');
    updateUI();
    return true;
  }
  return false;
}

async function refreshActiveTranscribeTask(tabId) {
  const task = await getActiveTranscribeTask(tabId);
  if (applyActiveTranscribeTask(task)) {
    return task;
  }
  activeTranscribeTask = null;
  runBtn.disabled = false;
  updateUI();
  return task;
}

// Fetch video info (bvid, aid, cid) from Bilibili
async function fetchVideoInfo(pageUrl) {
  setStatus('正在获取视频信息...');

  const bvMatch = pageUrl.match(/\/video\/(BV[\w]+)/) || pageUrl.match(/[?&]bvid=(BV[\w]+)/);
  if (!bvMatch) {
    throw new Error('URL 中未找到 BV 号');
  }
  const bvid = bvMatch[1];

  // Get aid and cid from view API
  const viewUrl = `https://api.bilibili.com/x/web-interface/view?bvid=${bvid}`;
  const viewRes = await fetch(viewUrl,{credentials:'include'});
  const viewData = await viewRes.json();

  const aid = viewData?.data?.aid;
  if (!aid) {
    throw new Error(`视频信息获取失败 (code: ${viewData?.code}, msg: ${viewData?.message || '未知'})`);
  }

  // Determine cid based on page number (for multi-part videos)
  const pMatch = pageUrl.match(/[?&]p=(\d+)/);
  const pageNum = pMatch ? parseInt(pMatch[1], 10) : 1;
  const pages = viewData?.data?.pages;
  const cid = pages?.[pageNum - 1]?.cid || viewData?.data?.cid;
  if (!cid) {
    throw new Error(`未找到第 ${pageNum} P 的视频信息`);
  }

  const title = viewData?.data?.title || '';
  return { bvid, aid, cid, title, duration: pages?.[pageNum - 1]?.duration || viewData?.data?.duration || 0, page: pageNum };
}

// Fetch subtitle for given aid/cid, returns subtitle body or null
async function fetchSubtitle(bvid, aid, cid) {
  setStatus(`正在获取字幕... (${bvid})`);

  const playerUrl = `https://api.bilibili.com/x/player/wbi/v2?aid=${aid}&cid=${cid}`;
  const playerRes = await fetch(playerUrl,{credentials:'include'});
  const playerData = await playerRes.json();

  const subtitles = playerData?.data?.subtitle?.subtitles;
  if (!subtitles || subtitles.length === 0) {
    return null;
  }

  // Prefer Chinese AI subtitle
  const zhSub = subtitles.find(s => /zh/.test(s.lan)) || subtitles[0];
  if (!zhSub) {
    return null;
  }

  let subtitleUrl = zhSub.subtitle_url;
  if (subtitleUrl.startsWith('//')) subtitleUrl = 'https:' + subtitleUrl;

  const subRes = await fetch(subtitleUrl);
  const subData = await subRes.json();

  if (!subData?.body || subData.body.length === 0) {
    return null;
  }

  return { body: subData.body, lan: zhSub.lan };
}

// Fetch the smallest audio stream URL from playurl API
async function fetchSmallestAudioUrl(aid, cid) {
  const url = `https://api.bilibili.com/x/player/wbi/playurl?avid=${aid}&cid=${cid}&qn=32&fnver=0&fnval=4048&fourk=1`;
  const res = await fetch(url);
  const data = await res.json();
  if (data.code !== 0) throw new Error(`playurl API error: ${data.message}`);
  const audio = data.data.dash.audio;
  const smallest = audio.reduce((min, a) => a.bandwidth < min.bandwidth ? a : min);

  // 过滤掉 mcdn.bilivideo.cn 域名的 URL，优先使用其他 CDN
  const isMcdn = (u) => { if (!u) return false; const h = new URL(u).hostname; return h === 'mcdn.bilivideo.cn' || h.endsWith('.mcdn.bilivideo.cn'); };
  const allUrls = [smallest.baseUrl, ...(smallest.backupUrl || [])];
  const filtered = allUrls.filter(u => !isMcdn(u));
  const candidates = filtered.length > 0 ? filtered : allUrls;
  return { baseUrl: candidates[0], backupUrl: candidates[1] };
}

// Convert seconds to SRT time format: HH:MM:SS,mmm
function secondsToSrtTime(seconds) {
  return VidSiftPlatforms.srtTime(seconds);
  /*
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  const ms = Math.round((seconds % 1) * 1000);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
  */
}

// Convert Bilibili subtitle JSON array to SRT format string
function subtitleToSrt(body) {
  return body.map((item, i) => {
    return `${i + 1}\n${secondsToSrtTime(item.from)} --> ${secondsToSrtTime(item.to)}\n${item.content}`;
  }).join('\n\n');
}

// Main flow
async function run(collect=false) {
  if (isRunning) return;
  const diagnosticId='click_'+Date.now()+'_'+Math.random().toString(36).slice(2);
  hideError();isRunning=true;canClose=false;
  try {
    // The source was identified before enabling the button. Submit the click
    // synchronously rather than depending on another popup-owned API callback.
    const tab=sourceTabSnapshot;
    const source=sourceDiscoverySnapshot?.source||VidSiftPlatforms.identify(tab?.url);
    if(!source)throw new Error('请在 B站、YouTube 或抖音视频页面使用此扩展。');
    popupDiagnostic(diagnosticId,'popup.clicked',{},tab.id,tab.url);
    if(transcribeService==='local'&&source.platform!=='douyin'){
      const modelAccess={origins:['https://*.huggingface.co/*','https://cdn.jsdelivr.net/*']};
      const granted=await (collect?chrome.permissions.contains(modelAccess):chrome.permissions.request(modelAccess));
      if(!granted)throw new Error('本地模型权限未授予，请在设置页完成配置');
    }
    const port=chrome.runtime.connect({name:'vidsift-video'});
    port.onMessage.addListener(msg=>{
      if(msg.type==='ACCEPTED'){canClose=true;cancelBtn.style.display='';runBtn.disabled=true;setStatus(msg.text);}
      if(msg.type==='STATUS')setStatus(msg.text);
      if(msg.type==='ERROR'||msg.type==='DONE'){
        setStatus(msg.text);
        if(msg.type==='ERROR')showError(msg.text);
        isRunning=false;cancelBtn.style.display='none';activeTranscribeTask=null;runBtn.disabled=false;updateUI();
      }
    });
    port.onDisconnect.addListener(()=>{if(isRunning){isRunning=false;runBtn.disabled=false;updateUI();setStatus('弹窗连接已断开；重新打开扩展可查看后台任务状态');}});
    // Transfer the click snapshot before metadata, subtitles or media are fetched.
    port.postMessage({type:'START_VIDEO_TASK',diagnosticId,sourceUrl:source.url,source,clickedSource:sourceDiscoverySnapshot?.source,clickedPageSource:sourceDiscoverySnapshot?.pageSource,openerTabId:tab.id,collect,bgOpen:collect||bgOpenCheckbox.checked,tempChat:!collect&&tempChatCheckbox.checked,forceAudio:forceAIStudioCheckbox.checked,screenshotSettings,audioSettings,transcribeService,model:localModel,device:localDevice,localSettings:douyinLocalSettings,groqSettings});
    runBtn.disabled=true;
    collectBtn.disabled=true;
    setStatus('正在交给后台接收...');
  } catch(e) {
    popupDiagnostic(diagnosticId,'popup.failed',{errorName:e.name,category:'operation_failed'});
    isRunning=false;runBtn.disabled=false;updateUI();showError(e.message);
  }
}

runBtn.addEventListener('click', () => run());
collectBtn.addEventListener('click', () => run(true));

// Init: load transcribeService config, check if current page is bilibili video, pre-check subtitle
(async () => {
  try {
    const [initialTab] = await chrome.tabs.query({active:true,currentWindow:true});
    if(globalThis.VidSiftSummaryPopup?.conversationUrl(initialTab?.url)){
      await VidSiftSummaryPopup.open(initialTab);return;
    }
    document.getElementById('optionArea').style.display='';
    // 先应用统一转写默认，再读取本次选择。
    await DouyinLocalSettings.migrate(chrome.storage.local);
    const storageResult = await chrome.storage.local.get(['transcribeService', 'localModel', 'localDevice', 'screenshotSettings','audioSettings','douyinTranscribeService','douyinLocalSettings','groqSettings']);
    screenshotSettings = ScreenshotSettings.normalize(storageResult.screenshotSettings);
    audioSettings = AudioSettings.normalize(storageResult.audioSettings);
    screenshotCheckbox.checked=screenshotSettings.enabled;
    screenshotLabel.textContent=screenshotSettings.enabled?'图片提取·开':'图片提取·关';
    transcribeService = storageResult.transcribeService || 'groq';
    localModel = storageResult.localModel || null;
    localDevice = storageResult.localDevice || null;
    updateUI();

    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    sourceTabSnapshot=tab;
    const pageUrl = tab.url || '';
    popupDiagnostic(popupDiagnosticId,'popup.source',{},tab.id,pageUrl);
    let discoveryError='';
    const discovered=await chrome.runtime.sendMessage({type:'VIDSIFT_DISCOVER_SOURCE',tabId:tab.id});
    if(discovered?.ok)sourceDiscoverySnapshot=discovered.snapshot;
    else discoveryError=discovered?.error||'';
    currentPlatform=sourceDiscoverySnapshot?.source?.platform || '';
    if(currentPlatform){
      const selected=DouyinLocalSettings.resolve(currentPlatform,storageResult);
      transcribeService=selected.service;localModel=selected.model;localDevice=selected.device;douyinLocalSettings=selected.settings;groqSettings=selected.groq;updateUI();
    }
    const taskStatus = await getActiveTranscribeTask(tab.id);
    if (!sourceDiscoverySnapshot) {
      viewingTaskTarget=true;
      if(taskStatus.active||taskStatus.sourceTabId!==tab.id){
        if(!applyActiveTranscribeTask(taskStatus)){runBtn.textContent='视频任务已结束';setStatus(taskStatus.statusText||'视频任务已结束');}
      }else{runBtn.textContent='请从视频页开始';setStatus(discoveryError||'请在 B站、YouTube 或抖音视频页面使用');}
      runBtn.disabled=true;return;
    }
    collectBtn.hidden=false;
    void globalThis.VidSiftSummaryPopup?.open(tab,sourceDiscoverySnapshot.source.url);
    activeTranscribeTask = taskStatus.active ? taskStatus : null;
    if (currentPlatform !== 'bilibili') {
      forceAIStudioLabel.style.display=''; runBtn.disabled=false;
      if(!applyActiveTranscribeTask(taskStatus)) {
        const source=sourceDiscoverySnapshot.source;
        setStatus(taskStatus.statusText || (currentPlatform==='douyin'?'将总结：'+(source.title||'抖音作品 '+source.videoId):'已识别 YouTube 视频，点击后提取内容'));
        updateUI();
      }
      return;
    }

    try {
      cachedVideoInfo = await fetchVideoInfo(sourceDiscoverySnapshot.source.url);
      const subtitle = await fetchSubtitle(cachedVideoInfo.bvid, cachedVideoInfo.aid, cachedVideoInfo.cid);
      cachedHasSubtitle = !!subtitle;
      updateUI();
      if (cachedHasSubtitle) {
        forceAIStudioLabel.style.display = '';
        setStatus(subtitle.lan === 'ai-zh' ? '已识别 AI 中文字幕' : `已识别 ${subtitle.lan} 字幕`);
      } else {
        setStatus('未发现可用字幕');
      }
    } catch (e) {
      // Pre-check failed, run() will retry
      setStatus('字幕探测失败，将在点击时重试');
    } finally {
      if (!applyActiveTranscribeTask(activeTranscribeTask)) {
        runBtn.disabled = false;
        if(taskStatus.statusText)setStatus(taskStatus.statusText);
      }
      updateUI();
    }
  } catch (e) {
    popupDiagnostic(popupDiagnosticId,'popup.initialization_failed',{errorName:e.name,category:'operation_failed'});
    showError(`扩展初始化失败：${e.message}`);
    setStatus('请刷新视频页并重新打开扩展；若仍失败，请在扩展管理页重新加载知行视频总结。');
    runBtn.disabled = true;
    collectBtn.disabled = true;
    runBtn.textContent = '初始化失败';
  }
})();

// Reopened popups follow worker state; the video page carries no status overlay.
setInterval(async()=>{
 if(statusTabId==null||(!activeTranscribeTask?.active&&!isRunning))return;
 try{
  const state=await getActiveTranscribeTask(statusTabId);
  if(state.active){applyActiveTranscribeTask(state);return;}
  activeTranscribeTask=null;isRunning=false;runBtn.disabled=viewingTaskTarget;cancelBtn.style.display='none';
  if(viewingTaskTarget)runBtn.textContent='视频任务已结束';
  if(state.statusText)setStatus(state.statusText);updateUI();
 }catch(e){showError(e.message);}
},1000);
