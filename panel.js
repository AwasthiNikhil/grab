// Runs inside the page: gathers every image-like asset (URL or inline SVG), tagged by source.
function collect() {
  const m = new Map();
  const add = (u, src, extra) => {
    if (!u) return;
    try { u = new URL(u, location.href).href } catch { return }
    if (u.startsWith("blob:") || m.has(u)) return;
    m.set(u, { url: u, src, ...extra });
  };
  // Video: direct files and HLS/DASH playlists only (blob:/MSE streams are skipped). Deliberately not a YouTube downloader.
  if (!/(^|\.)(youtube\.com|youtu\.be|googlevideo\.com)$/.test(location.hostname)) {
    document.querySelectorAll("video").forEach(v => add(v.currentSrc || v.src, "video",
      { video: true, w: v.videoWidth, h: v.videoHeight, dur: isFinite(v.duration) ? v.duration : undefined }));
    document.querySelectorAll("video source[src]").forEach(s => add(s.src, "video", { video: true }));
    performance.getEntriesByType("resource").forEach(r => {
      if (/\.(mp4|webm|mov|m4v|ogv|m3u8|mpd)(\?|#|$)/i.test(r.name)) add(r.name, "video", { video: true });
    });
  }
  document.querySelectorAll("img").forEach(i => add(i.currentSrc || i.src, "img"));
  document.querySelectorAll("img[srcset],source[srcset]").forEach(e =>
    e.srcset.split(",").forEach(s => add(s.trim().split(/\s+/)[0], "srcset")));
  document.querySelectorAll("video[poster]").forEach(v => add(v.poster, "poster"));
  document.querySelectorAll("link[rel*=icon],link[rel=mask-icon],meta[property='og:image'],meta[name='twitter:image']")
    .forEach(e => add(e.href || e.content, "icon/meta"));
  document.querySelectorAll("*").forEach(el => {
    for (const x of getComputedStyle(el).backgroundImage.matchAll(/url\(["']?(.*?)["']?\)/g)) add(x[1], "css-bg");
  });
  performance.getEntriesByType("resource").forEach(r => {
    if (r.initiatorType === "img" || /\.(png|jpe?g|gif|webp|avif|svg|ico)(\?|#|$)/i.test(r.name)) add(r.name, "network");
  });
  document.querySelectorAll("svg").forEach((s, n) => {
    const c = s.cloneNode(true);
    if (!c.getAttribute("xmlns")) c.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    const str = new XMLSerializer().serializeToString(c);
    const r = s.getBoundingClientRect();
    m.set("inline-svg-" + n, {
      url: "data:image/svg+xml;charset=utf-8," + encodeURIComponent(str), src: "inline-svg",
      name: `inline-svg-${n + 1}.svg`, type: "svg", inline: true, svg: str,
      bytes: new Blob([str]).size, w: Math.round(r.width), h: Math.round(r.height),
    });
  });
  return [...m.values()];
}

const $ = id => document.getElementById(id);
const fmt = b => b == null ? "?" : b < 1024 ? b + " B" : b < 1048576 ? (b / 1024).toFixed(1) + " KB" : (b / 1048576).toFixed(2) + " MB";
const extOf = u => (u.split(/[?#]/)[0].match(/\.(\w{2,5})$/) || [])[1];
const MIME = { "image/svg+xml": "svg", "image/jpeg": "jpg", "image/x-icon": "ico", "image/vnd.microsoft.icon": "ico",
  "application/vnd.apple.mpegurl": "m3u8", "application/x-mpegurl": "m3u8", "application/dash+xml": "mpd", "video/quicktime": "mov" };
const fmtDur = s => s ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}` : null;
const hls = it => it.type === "m3u8" || it.type === "mpd"; // playlists: listed and copyable, not downloadable yet
const meta = it => [it.type, it.w ? `${it.w}×${it.h}` : null, fmtDur(it.dur), hls(it) ? null : fmt(it.bytes), it.src].filter(Boolean).join(" · ");
let items = [], host = "assets", pageTitle = "", sel = new Set(), active = new Set(), activeSrc = new Set(), scanId = 0;

function nameOf(it) {
  if (it.name) return it.name;
  let n = it.url.startsWith("data:") ? "inline-data-image" : decodeURIComponent(it.url.split(/[?#]/)[0].split("/").pop() || "asset");
  if (!/\.\w{2,5}$/.test(n)) n += "." + (it.type || "img");
  return n.replace(/[^\w.\- ]/g, "_");
}

async function probe(it) {
  if (it.inline) return;
  if (it.url.startsWith("data:")) { it.bytes = Math.round(it.url.length * 0.75); it.type = it.url.slice(5).split(/[;,]/)[0].split("/")[1]; return }
  try {
    let r = await fetch(it.url, { method: "HEAD" });
    let len = r.headers.get("content-length");
    if (!len && !it.video) { r = await fetch(it.url); len = (await r.blob()).size } // no length header: download to measure (never for video)
    if (len != null) it.bytes = +len;
    const ct = (r.headers.get("content-type") || "").split(";")[0];
    it.type = MIME[ct] || ct.split("/")[1] || extOf(it.url);
  } catch {}
  it.type ||= extOf(it.url) || "?";
}

function visible() {
  const q = $("q").value.toLowerCase(), kb = +$("minKB").value * 1024, mw = +$("minW").value;
  const out = items.filter(i =>
    (!active.size || active.has(i.type)) && (!activeSrc.size || activeSrc.has(i.src)) && (i.bytes || 0) >= kb && (i.w || 0) >= mw &&
    (!q || nameOf(i).toLowerCase().includes(q) || i.url.toLowerCase().includes(q)));
  const by = {
    size: (a, b) => (b.bytes || 0) - (a.bytes || 0),
    dims: (a, b) => (b.w * b.h || 0) - (a.w * a.h || 0),
    name: (a, b) => nameOf(a).localeCompare(nameOf(b)),
    type: (a, b) => String(a.type).localeCompare(b.type),
  }[$("sort").value];
  return by ? out.sort(by) : out;
}

// In-panel preview: click a row to open, Esc or Close to dismiss.
let pvTok = 0, busy = false;
function showPreview(it) {
  pvTok++;
  $("pvstat").textContent = "";
  $("pvname").textContent = nameOf(it);
  const playable = it.video && !hls(it);
  $("pvimg").hidden = it.video;
  $("pvvid").hidden = !playable;
  if (playable) $("pvvid").src = it.url; else if (!it.video) $("pvimg").src = it.url;
  $("pvmeta").textContent = meta(it) + (it.inline ? "" : "\n" + it.url) +
    (it.type === "mpd" ? "\nDASH manifests can't be downloaded yet. Copy the URL for yt-dlp or ffmpeg." : "");
  const d = btn("⬇ Download", () => dl(it));
  d.className = "primary";
  $("pvacts").replaceChildren(btn("Copy", () => navigator.clipboard.writeText(it.svg || it.url)), ...(hls(it) ? [] : [d]));
  $("pv").hidden = false;
  if (it.type === "m3u8") hlsPanel(it);
}

// ---- HLS (.m3u8): list qualities, then stream segments straight to a file you choose ----
const attrs = s => Object.fromEntries([...s.matchAll(/([A-Z0-9-]+)=("[^"]*"|[^,]*)/g)].map(m => [m[1], m[2].replace(/^"|"$/g, "")]));

async function loadPlaylist(url) {
  const text = await (await fetch(url)).text();
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean), abs = u => new URL(u, url).href;
  if (lines.some(l => l.startsWith("#EXT-X-STREAM-INF"))) { // master playlist: one entry per quality
    const variants = [];
    lines.forEach((l, i) => {
      if (!l.startsWith("#EXT-X-STREAM-INF:")) return;
      const a = attrs(l.slice(18));
      variants.push({ url: abs(lines[i + 1]), res: a.RESOLUTION, fps: +a["FRAME-RATE"] || 0, bw: +a.BANDWIDTH || 0 });
    });
    return { variants };
  }
  let init = null, enc = false, dur = 0, pending = 0;
  const segs = [];
  for (const l of lines) {
    if (l.startsWith("#EXT-X-KEY:") && attrs(l.slice(11)).METHOD !== "NONE") enc = true;
    else if (l.startsWith("#EXT-X-MAP:")) init = true;
    else if (l.startsWith("#EXTINF:")) pending = parseFloat(l.slice(8));
    else if (!l.startsWith("#")) { segs.push(abs(l)); dur += pending; pending = 0 }
  }
  return { segs, init, enc, dur, live: !text.includes("#EXT-X-ENDLIST") };
}

async function hlsPanel(it) {
  const tok = pvTok, st = t => { if (tok === pvTok) $("pvstat").textContent = t };
  st("Loading playlist…");
  let p;
  try { p = await loadPlaylist(it.url) } catch (e) { return st("Couldn't load playlist: " + e.message) }
  if (tok !== pvTok) return;
  const mkBtn = (label, url, file = label.replace(/\W+/g, "_")) => { const b = btn("⬇ " + label, () => saveHls(url, file, st)); b.className = "primary"; return b };
  if (p.variants) {
    st(`${p.variants.length} qualities. Pick one to download as .ts`);
    $("pvacts").append(...p.variants.sort((a, b) => b.bw - a.bw).map(v =>
      mkBtn(`${v.res || "?"}${v.fps ? "@" + Math.round(v.fps) : ""} · ${(v.bw / 1e6).toFixed(1)} Mbps`, v.url)));
  } else if (p.enc || p.init) {
    st("Encrypted or fMP4 streams aren't supported yet. Copy the URL for yt-dlp or ffmpeg.");
  } else {
    st(`${p.segs.length} segments · ${fmtDur(p.dur) || "?"}${p.live ? " · live (saves what's available now)" : ""}`);
    $("pvacts").append(mkBtn("Download .ts", it.url, ""));
  }
}

async function saveHls(url, label, st) {
  let handle; // must be the first await: the file picker needs the click's user activation
  try { handle = await showSaveFilePicker({ suggestedName: `${[pageTitle || host, label].filter(Boolean).join("-")}.ts` }) } catch { return }
  const ctl = new AbortController(), cancel = btn("Cancel", () => ctl.abort());
  $("pvacts").append(cancel);
  busy = true;
  let w;
  try {
    const p = await loadPlaylist(url);
    if (p.enc || p.init || !p.segs) throw new Error("encrypted or fMP4 stream, not supported yet");
    w = await handle.createWritable();
    const get = async u => { // small retry: CDN hiccups are common on long VODs
      for (let n = 0; ; n++) try { const r = await fetch(u, { signal: ctl.signal }); if (!r.ok) throw new Error("HTTP " + r.status); return await r.arrayBuffer() }
      catch (e) { if (n >= 2 || ctl.signal.aborted) throw e }
    };
    // ponytail: fetches 6 segments in parallel then writes them in order; a rolling window would be a little faster
    for (let i = 0; i < p.segs.length; i += 6) {
      for (const b of await Promise.all(p.segs.slice(i, i + 6).map(get))) await w.write(b);
      st(`${Math.min(i + 6, p.segs.length)}/${p.segs.length} segments`);
    }
    await w.close();
    st("Saved ✓ (plays in VLC and most players)");
  } catch (e) {
    await w?.abort().catch(() => {});
    st(ctl.signal.aborted ? "Cancelled" : "Failed: " + e.message);
  } finally { busy = false; cancel.remove() }
}
const closePreview = () => { if (busy) return; $("pv").hidden = true; $("pvvid").removeAttribute("src"); $("pvvid").load() }; // stop playback

function btn(label, fn) { const b = document.createElement("button"); b.textContent = label; b.onclick = fn; return b }

function renderVideos() {
  const vids = items.filter(i => i.video).slice(0, 4);
  $("vbar").replaceChildren(...vids.map(it => {
    const row = document.createElement("div");
    row.className = "vrow";
    row.innerHTML = `<span>▶</span><div class="info"><div class="name"></div><div class="meta"></div></div>`;
    row.querySelector(".name").textContent = pageTitle || nameOf(it);
    row.querySelector(".meta").textContent = meta(it);
    const b = btn(hls(it) && it.type === "mpd" ? "Copy URL" : "⬇ Download", () => it.type === "mpd" ? navigator.clipboard.writeText(it.url) : showPreview(it));
    b.className = "primary";
    row.append(b);
    return row;
  }));
}

function render() {
  renderVideos();
  const shown = visible();
  $("list").className = $("view").value;
  $("list").style.setProperty("--bg", $("bg").value);
  $("status").textContent = `${shown.length}/${items.length} · ${fmt(shown.reduce((s, i) => s + (i.bytes || 0), 0))} · ${shown.filter(i => sel.has(i.url)).length} selected`;
  $("list").replaceChildren(...shown.map(it => {
    const row = document.createElement("div");
    row.className = "row";
    row.innerHTML = `<input type=checkbox><img class="th"><div class="info"><div class="name"></div><div class="meta"></div><div class="url"></div></div><div class="acts"></div>`;
    const img = row.querySelector("img"), m = row.querySelector(".meta");
    if (it.video && hls(it)) {
      const th = Object.assign(document.createElement("div"), { className: "th", textContent: it.type.toUpperCase() });
      th.style.cssText = "display:flex;align-items:center;justify-content:center;font-weight:600;color:#6b7280";
      img.replaceWith(th);
    } else if (it.video) {
      const th = Object.assign(document.createElement("video"), { className: "th", muted: true, preload: "metadata", src: it.url.split("#")[0] + "#t=0.1" });
      th.onloadedmetadata = () => { it.w ||= th.videoWidth; it.h ||= th.videoHeight; it.dur ||= th.duration; m.textContent = meta(it) };
      img.replaceWith(th);
    } else {
      img.src = it.url;
      img.onload = () => { it.w ||= img.naturalWidth; it.h ||= img.naturalHeight; m.textContent = meta(it) };
    }
    const cb = row.querySelector("input");
    cb.checked = sel.has(it.url);
    cb.onchange = () => { cb.checked ? sel.add(it.url) : sel.delete(it.url); render() };
    row.querySelector(".name").textContent = nameOf(it);
    row.onclick = e => { if (!e.target.closest("button,input")) showPreview(it) }; // whole row opens the preview
    m.textContent = meta(it);
    row.querySelector(".url").textContent = it.inline ? "inline <svg>" : it.url;
    const acts = row.querySelector(".acts");
    if (!hls(it)) acts.append(btn("⬇", () => dl(it)));
    acts.append(btn("Copy", () => navigator.clipboard.writeText(it.svg || it.url)));
    return row;
  }));
}

function dl(it, folder) {
  if (hls(it)) return;
  chrome.downloads.download({ url: it.url, filename: (folder ? host + "/" : "") + nameOf(it), conflictAction: "uniquify" });
}

function buildChips() {
  const row = (el, key, set) => el.replaceChildren(...[...new Set(items.map(i => i[key]))].sort().map(v => {
    const c = document.createElement("button");
    c.className = "chip" + (set.has(v) ? " on" : ""); c.innerHTML = `${v} <small>${items.filter(i => i[key] === v).length}</small>`;
    c.onclick = () => { set.has(v) ? set.delete(v) : set.add(v); c.classList.toggle("on"); render() }; // none active = show all
    return c;
  }));
  row($("chips"), "type", active);
  row($("srcs"), "src", activeSrc);
}

// Fallback: paste any media URL (e.g. an .m3u8 copied from DevTools > Network) to add it to the list.
$("add").onkeydown = async e => {
  if (e.key !== "Enter") return;
  let u;
  try { u = new URL($("add").value.trim()).href } catch { return }
  $("add").value = "";
  if (items.some(i => i.url === u)) return;
  const it = { url: u, src: "manual", video: /\.(mp4|webm|mov|m4v|ogv|m3u8|mpd)(\?|#|$)/i.test(u) };
  items.push(it);
  await probe(it);
  buildChips(); render();
};

async function scan() {
  const id = ++scanId;
  $("status").textContent = "Scanning…";
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  let found;
  try {
    host = new URL(tab.url).hostname || "assets";
    pageTitle = (tab.title || "").replace(/[^\w .\-]+/g, " ").trim().slice(0, 60);
    [{ result: found }] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: collect });
  } catch (e) { items = []; render(); $("status").textContent = "Can't scan this page"; return }
  if (id !== scanId) return;
  const keys = ["v" + tab.id, "vo:" + new URL(tab.url).origin]; // video URLs the background worker saw on the wire
  const seen = await chrome.storage.session.get(keys);
  for (const u of keys.flatMap(k => seen[k] || [])) if (!found.some(i => i.url === u)) found.push({ url: u, src: "video", video: true });
  items = found; sel.clear(); active.clear(); activeSrc.clear();
  render();
  let n = 0, done = 0; // pool of 6 concurrent size lookups
  await Promise.all(Array(6).fill().map(async () => {
    while (n < items.length) { await probe(items[n++]); if (id === scanId && ++done % 10 === 0) $("status").textContent = `Measuring ${done}/${items.length}…` }
  }));
  if (id !== scanId) return;
  buildChips();
  render();
}

["q", "sort", "minKB", "minW", "view", "bg"].forEach(id => $(id).addEventListener("input", render));
$("scan").onclick = scan;
$("selAll").onchange = e => { visible().forEach(i => e.target.checked ? sel.add(i.url) : sel.delete(i.url)); render() };
$("dl").onclick = () => {
  const v = visible(), picked = v.filter(i => sel.has(i.url));
  (picked.length ? picked : v).forEach(i => dl(i, true)); // nothing ticked = download everything shown
};
chrome.tabs.onActivated.addListener(scan);
chrome.tabs.onUpdated.addListener((_, c, t) => { if (c.status === "complete" && t.active) scan() });
scan();

// shortcut toggle: background asks us to close; button shows/edits the key
chrome.windows.getCurrent().then(w => {
  const port = chrome.runtime.connect({ name: String(w.id) });
  port.onMessage.addListener(() => window.close());
});
chrome.commands.getAll().then(c => {
  $("keys").textContent = "⌨ " + (c.find(x => x.name === "toggle-panel")?.shortcut || "Set shortcut");
});
$("keys").onclick = () => chrome.tabs.create({ url: "chrome://extensions/shortcuts" });

$("pvclose").onclick = closePreview;
document.addEventListener("keydown", e => { if (e.key === "Escape") closePreview() });
