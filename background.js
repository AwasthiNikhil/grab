chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });

const open = new Map(); // windowId -> panel port, so the shortcut knows whether to open or close
chrome.runtime.onConnect.addListener(p => {
  const id = +p.name;
  open.set(id, p);
  p.onDisconnect.addListener(() => open.get(id) === p && open.delete(id));
});

chrome.commands.onCommand.addListener((cmd, tab) => {
  if (cmd !== "toggle-panel") return;
  const p = open.get(tab.windowId);
  if (p) p.postMessage("close");
  else chrome.sidePanel.open({ windowId: tab.windowId }); // must run synchronously inside the key gesture
});
