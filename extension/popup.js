const list = document.getElementById('list');
const helperEl = document.getElementById('helper');

const send = (msg) => chrome.runtime.sendMessage(msg).catch((e) => ({ error: String(e) }));
const active = (d) => ['queued', 'downloading', 'processing'].includes(d.status);

function h(tag, attrs = {}, children = []) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null) continue;
    if (k === 'text') n.textContent = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v);
  }
  for (const c of [].concat(children)) if (c != null) n.append(c);
  return n;
}

function size(b) {
  if (!b) return '';
  const u = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  while (b >= 1024 && i < 3) (b /= 1024), i++;
  return `${b >= 100 || i < 2 ? Math.round(b) : b.toFixed(1)} ${u[i]}`;
}

function eta(s) {
  if (s == null) return '';
  s = Math.round(s);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} left`;
}

function render(downloads) {
  const items = Object.values(downloads || {}).sort((a, b) => b.createdAt - a.createdAt);
  list.textContent = '';
  if (!items.length) {
    list.append(
      h('div', { class: 'empty muted' }, [
        'No downloads yet. Open a video on YouTube and press the ',
        h('b', { text: 'Download' }),
        ' button under it, or press ',
        h('code', { text: 'Alt+Shift+D' }),
        '.',
      ]),
    );
    return;
  }
  for (const d of items) {
    let status;
    if (d.status === 'downloading') status = [`${Math.floor(d.percent || 0)}%`, d.speed ? `${size(d.speed)}/s` : '', eta(d.eta)].filter(Boolean).join(' · ');
    else if (d.status === 'processing') status = 'Finishing up…';
    else if (d.status === 'queued') status = 'Starting…';
    else if (d.status === 'done') status = `Done · ${d.label}`;
    else if (d.status === 'cancelled') status = 'Cancelled';
    else status = d.error || 'Failed';

    const actions = h('span', { class: 'actions small' });
    if (active(d)) actions.append(h('button', { class: 'link', text: 'Cancel', onclick: () => send({ cmd: 'cancel', id: d.id }) }));
    if (d.status === 'done' && d.path) {
      actions.append(
        h('button', { class: 'link', text: 'Open', onclick: () => send({ cmd: 'open', path: d.path }) }),
        h('button', { class: 'link', text: 'Folder', onclick: () => send({ cmd: 'reveal', path: d.path }) }),
      );
    }
    if (d.status === 'error' || d.status === 'cancelled') {
      actions.append(h('button', { class: 'link', text: 'Retry', onclick: () => send({ cmd: 'retry', id: d.id }) }));
    }

    const thumb = h('a', {
      class: 'thumb',
      href: d.url,
      target: '_blank',
      title: 'Open on YouTube',
      style: d.videoId ? `background-image:url(https://i.ytimg.com/vi/${d.videoId}/mqdefault.jpg)` : null,
    });
    const body = h('div', { class: 'body' }, [
      h('div', { class: 'title', title: d.title, text: d.title }),
      h('div', { class: 'meta small' }, [h('span', { class: d.status === 'error' ? 'err' : 'muted', text: status }), actions]),
    ]);
    if (active(d)) {
      const pct = d.status === 'processing' ? 100 : d.status === 'queued' ? 2 : d.percent || 0;
      body.append(h('div', { class: 'bar' }, [h('div', { style: `width:${pct}%` })]));
    }
    list.append(h('div', { class: 'row' }, [thumb, body]));
  }
}

async function checkHelper() {
  const r = await send({ cmd: 'status' });
  const [dot, text] = helperEl.children;
  if (r.ok) {
    dot.className = 'dot ok';
    text.textContent = `Helper ready · yt-dlp ${r.status.ytdlp || 'missing'}`;
  } else {
    dot.className = 'dot bad';
    text.textContent = r.error === 'NOT_INSTALLED' ? 'Helper not installed' : 'Helper not responding';
    helperEl.style.cursor = 'pointer';
    helperEl.onclick = () => chrome.runtime.openOptionsPage();
  }
}

chrome.storage.session.get('downloads', (r) => render(r.downloads));
chrome.storage.onChanged.addListener((c, area) => area === 'session' && c.downloads && render(c.downloads.newValue));
document.getElementById('clear').onclick = () => send({ cmd: 'clear' });
document.getElementById('settings').onclick = () => chrome.runtime.openOptionsPage();
checkHelper();
