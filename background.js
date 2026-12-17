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

// Record video/playlist requests per tab as they happen (the page's own request log overflows on busy sites like Twitch).
const VIDEO = /\.(mp4|webm|mov|m4v|ogv|m3u8|mpd)(\?|#|$)/i, BLOCK = /youtube\.com|youtu\.be|googlevideo\.com/i; // not a YouTube downloader
let queue = Promise.resolve(); // serialize read-modify-write on session storage
chrome.webRequest.onBeforeRequest.addListener(d => {
  if (!VIDEO.test(d.url) || BLOCK.test(d.url) || BLOCK.test(d.initiator || "")) return;
  queue = queue.then(async () => {
    // requests from workers have no tab: file them under the page origin instead
    const k = d.tabId >= 0 ? "v" + d.tabId : "vo:" + (d.initiator || ""), cur = (await chrome.storage.session.get(k))[k] || [];
    if (!cur.includes(d.url)) await chrome.storage.session.set({ [k]: [...cur, d.url].slice(-50) });
  });
}, { urls: ["<all_urls>"] });
chrome.tabs.onUpdated.addListener((id, c) => { if (c.status === "loading") chrome.storage.session.remove("v" + id) }); // fresh page load = fresh list
chrome.tabs.onRemoved.addListener(id => chrome.storage.session.remove("v" + id));
