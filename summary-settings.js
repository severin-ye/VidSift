'use strict';
(async()=>{
  const byId=id=>document.getElementById(id);
  const toggle=byId('desktopToggle'),status=byId('desktopStatus');
  const access={permissions:['notifications']};
  let enabled=false;
  async function refresh(){
    enabled=await chrome.permissions.contains(access);
    toggle.textContent=enabled?'桌面通知·开':'桌面通知·关';
    toggle.setAttribute('aria-pressed',String(enabled));
    toggle.disabled=false;
    if(enabled&&await chrome.notifications.getPermissionLevel()!=='granted')
      status.textContent='浏览器通知被阻止，请检查系统通知设置。';
  }
  toggle.addEventListener('click',async()=>{
    try{
      const ok=enabled?await chrome.permissions.remove(access):await chrome.permissions.request(access);
      status.textContent=ok?'已更新':'未更改通知权限，角标和任务列表仍可用。';
      await refresh();
    }catch{status.textContent='桌面通知权限更新失败，请检查浏览器设置。';}
  });
  chrome.permissions.onAdded.addListener(refresh);
  chrome.permissions.onRemoved.addListener(refresh);
  byId('parallelForm').addEventListener('submit',async event=>{
    event.preventDefault();
    const summaryLimits={chatgpt:byId('summaryLimit').valueAsNumber,groq:byId('groqLimit').valueAsNumber};
    try{
      await chrome.storage.local.set({summaryLimits});
      byId('parallelStatus').textContent='已保存 · 总结 '+summaryLimits.chatgpt+'，转写 '+summaryLimits.groq;
    }catch{byId('parallelStatus').textContent='并发数保存失败，请重试。';}
  });
  const {summaryLimits}=await chrome.storage.local.get('summaryLimits');
  byId('summaryLimit').value=summaryLimits?.chatgpt??3;
  byId('groqLimit').value=summaryLimits?.groq??2;
  await refresh();
})();
