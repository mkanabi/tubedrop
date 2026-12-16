// Tubedrop service worker.
// Owns the connection to the native helper, the list of downloads, the
// context menus and the keyboard shortcut.

const HOST = 'io.github.mkanabi.tubedrop';
const MAX_HISTORY = 40;
const INFO_TTL = 10 * 60 * 1000;

const DEFAULTS = {
  downloadDir: '',
  subfolder: true,
  defaultQuality: 'best', // 'best' | '2160' | '1440' | '1080' | '720' | '480' | '360'
  audioFormat: 'mp3',
  compatible: false,
  subtitles: false,
  hidePremiumButton: true,
  cookiesFromBrowser: '',
  prefetch: true,
};

let port = null;
let lastHostError = null;
let reqSeq = 0;
const pending = new Map(); // reqId -> resolve
let statusWaiters = [];
let updateWaiters = [];
const infoCache = new Map(); // url -> { at, data }

let downloads = {}; // id -> download record
let loaded = null;
let saveTimer = null;

chrome.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_AND_UNTRUSTED_CONTEXTS' });

// ------------------------------------------------------------------ storage

async function getSettings() {
  return { ...DEFAULTS, ...(await chrome.storage.sync.get(DEFAULTS)) };
}

function loadDownloads() {
  if (!loaded) {
    loaded = chrome.storage.session.get('downloads').then((r) => {
      downloads = { ...(r.downloads || {}), ...downloads };
    });
  }
  return loaded;
}

function saveDownloads(now = false) {
  clearTimeout(saveTimer);
  const write = () => {
    const ids = Object.keys(downloads).sort((a, b) => downloads[a].createdAt - downloads[b].createdAt);
    while (ids.length > MAX_HISTORY) {
      const id = ids.find((i) => !isActive(downloads[i]));
      if (!id) break;
      delete downloads[id];
      ids.splice(ids.indexOf(id), 1);
    }
    chrome.storage.session.set({ downloads });
    updateBadge();
  };
  if (now) write();
  else saveTimer = setTimeout(write, 120);
}

function isActive(d) {
  return d && (d.status === 'queued' || d.status === 'downloading' || d.status === 'processing');
}

function updateBadge() {
  const active = Object.values(downloads).filter(isActive).length;
  chrome.action.setBadgeBackgroundColor({ color: '#ff0033' });
  chrome.action.setBadgeText({ text: active ? String(active) : '' });
}

// ------------------------------------------------------------- native host

function friendlyError(message) {
  if (!message) return 'The helper stopped unexpectedly.';
  if (/not found|not registered|forbidden/i.test(message)) return 'NOT_INSTALLED';
  return message;
}

function connect() {
  if (port) return port;
  try {
    port = chrome.runtime.connectNative(HOST);
  } catch (e) {
    lastHostError = friendlyError(e.message);
    return null;
  }
  lastHostError = null;
  port.onMessage.addListener(onHostMessage);
  port.onDisconnect.addListener(() => {
    lastHostError = friendlyError(chrome.runtime.lastError?.message);
    port = null;
    for (const resolve of pending.values()) resolve({ error: lastHostError });
    pending.clear();
    statusWaiters.forEach((w) => w({ ok: false, error: lastHostError }));
    statusWaiters = [];
    updateWaiters.forEach((w) => w({ ok: false, message: lastHostError }));
    updateWaiters = [];
    let changed = false;
    for (const d of Object.values(downloads)) {
      if (isActive(d)) {
        d.status = 'error';
        d.error = lastHostError === 'NOT_INSTALLED' ? 'The Tubedrop helper is not installed.' : lastHostError;
        changed = true;
      }
    }
    if (changed) saveDownloads(true);
  });
  return port;
}

async function post(message) {
  const p = connect();
  if (!p) return false;
  message.settings = await getSettings();
  try {
    p.postMessage(message);
    return true;
  } catch (e) {
    lastHostError = friendlyError(e.message);
    return false;
  }
}

function onHostMessage(msg) {
  switch (msg.type) {
    case 'status':
      statusWaiters.forEach((w) => w({ ok: true, status: msg }));
      statusWaiters = [];
      break;
    case 'info': {
      const resolve = pending.get(msg.reqId);
      pending.delete(msg.reqId);
      if (resolve) resolve(msg);
      break;
    }
    case 'progress':
    case 'done':
    case 'error':
    case 'cancelled': {
      const d = downloads[msg.id];
      if (!d) break;
      if (msg.type === 'progress') {
        d.status = msg.status;
        if (msg.title) d.title = msg.title;
        d.percent = msg.percent;
        d.speed = msg.speed;
        d.eta = msg.eta;
      } else if (msg.type === 'done') {
        d.status = 'done';
        d.percent = 100;
        d.path = msg.path;
        if (msg.title) d.title = msg.title;
        d.finishedAt = Date.now();
      } else if (msg.type === 'error') {
        d.status = 'error';
        d.error = msg.message;
      } else {
        d.status = 'cancelled';
      }
      saveDownloads(msg.type !== 'progress');
      break;
    }
    case 'updated':
      updateWaiters.forEach((w) => w(msg));
      updateWaiters = [];
      // Restart the helper so it loads the new yt-dlp.
      if (msg.ok && port && !Object.values(downloads).some(isActive)) {
        port.disconnect();
        port = null;
        infoCache.clear();
      }
      break;
    default:
      console.warn('Tubedrop helper:', msg);
  }
}

function hostStatus() {
  return new Promise(async (resolve) => {
    const timer = setTimeout(() => resolve({ ok: false, error: lastHostError || 'The helper did not answer.' }), 8000);
    statusWaiters.push((r) => {
      clearTimeout(timer);
      resolve(r);
    });
    if (!(await post({ type: 'status' }))) {
      clearTimeout(timer);
      statusWaiters = [];
      resolve({ ok: false, error: lastHostError });
    }
  });
}

function videoInfo(url) {
  const cached = infoCache.get(url);
  if (cached && Date.now() - cached.at < INFO_TTL) return Promise.resolve(cached.data);
  return new Promise(async (resolve) => {
    const reqId = ++reqSeq;
    const timer = setTimeout(() => {
      pending.delete(reqId);
      resolve({ error: 'YouTube took too long to answer.' });
    }, 45000);
    pending.set(reqId, (data) => {
      clearTimeout(timer);
      if (!data.error) infoCache.set(url, { at: Date.now(), data });
      resolve(data);
    });
    if (!(await post({ type: 'info', reqId, url }))) {
      clearTimeout(timer);
      pending.delete(reqId);
      resolve({ error: lastHostError });
    }
  });
}

async function startDownload(req) {
  await loadDownloads();
  const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
  const record = {
    id,
    url: req.url,
    videoId: req.videoId || null,
    title: req.title || 'YouTube video',
    kind: req.kind === 'audio' ? 'audio' : 'video',
    height: req.height ? Number(req.height) : null,
    audioFormat: req.audioFormat || null,
    label: req.label || (req.kind === 'audio' ? 'Audio' : req.height ? `${req.height}p` : 'Best quality'),
    pageId: req.pageId || null,
    status: 'queued',
    percent: 0,
    createdAt: Date.now(),
  };
  downloads[id] = record;
  saveDownloads(true);
  const settings = await getSettings();
  const ok = await post({
    type: 'download',
    id,
    url: record.url,
    kind: record.kind,
    height: record.height,
    audioFormat: record.audioFormat || settings.audioFormat,
    compatible: settings.compatible,
    subtitles: settings.subtitles,
  });
  if (!ok) {
    record.status = 'error';
    record.error = lastHostError === 'NOT_INSTALLED' ? 'The Tubedrop helper is not installed.' : lastHostError;
    saveDownloads(true);
  }
  return { id, error: ok ? null : lastHostError };
}

// ------------------------------------------------------------ messaging

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    await loadDownloads();
    switch (msg.cmd) {
      case 'status':
        return hostStatus();
      case 'info':
        return videoInfo(msg.url);
      case 'download':
        return startDownload(msg);
      case 'cancel':
        if (downloads[msg.id]?.status === 'queued' && !port) {
          downloads[msg.id].status = 'cancelled';
          saveDownloads(true);
        }
        await post({ type: 'cancel', id: msg.id });
        return { ok: true };
      case 'retry': {
        const old = downloads[msg.id];
        if (!old) return { error: 'Not found' };
        delete downloads[msg.id];
        return startDownload(old);
      }
      case 'remove':
        if (!isActive(downloads[msg.id])) delete downloads[msg.id];
        saveDownloads(true);
        return { ok: true };
      case 'clear':
        for (const [id, d] of Object.entries(downloads)) if (!isActive(d)) delete downloads[id];
        saveDownloads(true);
        return { ok: true };
      case 'reveal':
      case 'open':
        await post({ type: msg.cmd, path: msg.path });
        return { ok: true };
      case 'update':
        return new Promise(async (resolve) => {
          updateWaiters.push(resolve);
          if (!(await post({ type: 'update' }))) resolve({ ok: false, message: lastHostError });
        });
      case 'openOptions':
        chrome.runtime.openOptionsPage();
        return { ok: true };
      default:
        return { error: 'Unknown command' };
    }
  })().then(sendResponse, (e) => sendResponse({ error: String(e) }));
  return true;
});

// ------------------------------------------------- shortcut & context menu

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'open-download-menu') return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.url?.startsWith('https://www.youtube.com/')) {
    chrome.tabs.sendMessage(tab.id, { cmd: 'openMenu' }).catch(() => {});
  }
});

const VIDEO_PATTERNS = [
  'https://www.youtube.com/watch*',
  'https://www.youtube.com/shorts/*',
  'https://youtu.be/*',
  'https://m.youtube.com/watch*',
];

chrome.runtime.onInstalled.addListener((details) => {
  chrome.contextMenus.removeAll(() => {
    for (const [id, title] of [
      ['tubedrop-video', 'Download video'],
      ['tubedrop-audio', 'Download audio only'],
    ]) {
      chrome.contextMenus.create({
        id: `${id}-link`,
        title,
        contexts: ['link'],
        targetUrlPatterns: VIDEO_PATTERNS,
      });
      chrome.contextMenus.create({
        id: `${id}-page`,
        title,
        contexts: ['page', 'video'],
        documentUrlPatterns: VIDEO_PATTERNS.slice(0, 2),
      });
    }
  });
  if (details.reason === 'install') chrome.runtime.openOptionsPage();
});

function cleanVideoUrl(raw) {
  try {
    const u = new URL(raw);
    if (u.hostname === 'youtu.be') return `https://www.youtube.com/watch?v=${u.pathname.slice(1, 12)}`;
    const v = u.searchParams.get('v');
    if (v) return `https://www.youtube.com/watch?v=${v}`;
    const m = u.pathname.match(/^\/shorts\/([\w-]{11})/);
    if (m) return `https://www.youtube.com/shorts/${m[1]}`;
  } catch {}
  return raw;
}

function videoIdOf(url) {
  return url.match(/(?:v=|shorts\/)([\w-]{11})/)?.[1] || null;
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  const url = cleanVideoUrl(info.linkUrl || info.pageUrl);
  const settings = await getSettings();
  const audio = String(info.menuItemId).startsWith('tubedrop-audio');
  const isPage = !info.linkUrl;
  const height = /^\d+$/.test(settings.defaultQuality) ? Number(settings.defaultQuality) : null;
  startDownload({
    url,
    videoId: videoIdOf(url),
    title: isPage ? tab?.title?.replace(/ - YouTube$/, '') : info.selectionText || 'YouTube video',
    kind: audio ? 'audio' : 'video',
    height: audio ? null : height,
    audioFormat: settings.audioFormat,
  });
});

loadDownloads().then(updateBadge);
