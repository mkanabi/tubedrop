// Tubedrop content script: puts a Download button into YouTube's own UI.
(() => {
  if (window.__tubedropLoaded) return;
  window.__tubedropLoaded = true;

  const PAGE_ID = Math.random().toString(36).slice(2);
  const ICONS = {
    download:
      'M17 18v1H6v-1h11zm-.5-6.6-.7-.7-3.8 3.7V4h-1v10.4l-3.8-3.8-.7.7 5 5 5-4.9z',
    check:
      'M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4L9 16.2z',
    video:
      'M10 8v8l6-4-6-4zm11-5v18H3V3h18zm-1 1H4v16h16V4z',
    audio:
      'M12 4v9.38c-.73-.84-1.8-1.38-3-1.38-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4V8h6V4h-7zM9 19c-1.66 0-3-1.34-3-3s1.34-3 3-3 3 1.34 3 3-1.34 3-3 3zm9-12h-5V5h5v2z',
    folder:
      'M10 6.5 11.5 8H20v10H4V6h5.5l.5.5zM10 5H3v14h18V7h-9l-2-2z',
    play:
      'm7 4 13 8-13 8V4zm1 1.8v12.4L18.1 12 8 5.8z',
    gear:
      'M12 9.5a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5m0-1a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7zM13.8 3l.4 2.2c.6.2 1.1.5 1.6.9l2.1-.8 1.8 3.1-1.7 1.4c.1.6.1 1.3 0 1.9l1.7 1.4-1.8 3.1-2.1-.8c-.5.4-1 .7-1.6.9l-.4 2.2h-3.6l-.4-2.2c-.6-.2-1.1-.5-1.6-.9l-2.1.8-1.8-3.1 1.7-1.4a5.6 5.6 0 0 1 0-1.9L4.3 8.4l1.8-3.1 2.1.8c.5-.4 1-.7 1.6-.9L10.2 3h3.6m.8-1H9.4l-.5 2.5-.9.5-2.4-.9-2.6 4.5 1.9 1.6v1.1l-1.9 1.6 2.6 4.5 2.4-.9.9.5.5 2.5h5.2l.5-2.5.9-.5 2.4.9 2.6-4.5-1.9-1.6v-1.1l1.9-1.6-2.6-4.5-2.4.9-.9-.5-.5-2.5z',
    retry:
      'M12 5V2L8 6l4 4V7c3.3 0 6 2.7 6 6s-2.7 6-6 6-6-2.7-6-6H5c0 3.9 3.1 7 7 7s7-3.1 7-7-3.1-7-7-7z',
  };

  // Icons are built with DOM calls (no innerHTML) so YouTube's Trusted Types
  // policy never gets in the way.
  function svg(name) {
    const NS = 'http://www.w3.org/2000/svg';
    const node = document.createElementNS(NS, 'svg');
    node.setAttribute('viewBox', '0 0 24 24');
    node.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(NS, 'path');
    path.setAttribute('d', ICONS[name]);
    node.append(path);
    return node;
  }

  let settings = { hidePremiumButton: true, defaultQuality: 'ask', audioFormat: 'mp3' };
  let downloads = {};
  let lastChoice = null;
  let helper = null; // { ok, status } | { ok: false, error }
  const infoCache = new Map(); // videoId -> Promise<info>
  let menu = null; // { el, anchor, video }
  let alive = true;

  // ------------------------------------------------------------- helpers

  const extensionAlive = () => {
    try {
      return Boolean(chrome.runtime?.id);
    } catch {
      return false;
    }
  };

  async function send(message) {
    if (!extensionAlive()) {
      shutdown();
      return { error: 'Tubedrop was updated. Reload this page.' };
    }
    try {
      return (await chrome.runtime.sendMessage(message)) || {};
    } catch (e) {
      return { error: String(e?.message || e) };
    }
  }

  function el(tag, attrs = {}, children = []) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') node.className = v;
      else if (k === 'icon') node.append(svg(v));
      else if (k === 'text') node.textContent = v;
      else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v === true ? '' : v);
    }
    for (const c of [].concat(children)) if (c != null) node.append(c);
    return node;
  }

  function formatSize(bytes) {
    if (!bytes) return '';
    const units = ['B', 'KB', 'MB', 'GB'];
    let i = 0;
    while (bytes >= 1024 && i < units.length - 1) {
      bytes /= 1024;
      i++;
    }
    return `${bytes >= 100 || i < 2 ? Math.round(bytes) : bytes.toFixed(1)} ${units[i]}`;
  }

  function formatEta(sec) {
    if (sec == null || !isFinite(sec)) return '';
    sec = Math.round(sec);
    const m = Math.floor(sec / 60);
    const s = String(sec % 60).padStart(2, '0');
    return m >= 60 ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}:${s}` : `${m}:${s}`;
  }

  function qualityBadge(h) {
    if (h >= 2160) return ['4K', true];
    if (h >= 1440) return ['2K', true];
    if (h >= 720) return ['HD', true];
    return null;
  }

  function currentVideo() {
    const u = new URL(location.href);
    if (u.pathname === '/watch') {
      const id = u.searchParams.get('v');
      if (!id) return null;
      return { id, url: `https://www.youtube.com/watch?v=${id}`, type: 'watch' };
    }
    const m = u.pathname.match(/^\/shorts\/([\w-]{11})/);
    if (m) return { id: m[1], url: `https://www.youtube.com/shorts/${m[1]}`, type: 'shorts' };
    return null;
  }

  function currentTitle(video) {
    if (video?.type === 'watch') {
      const h1 = document.querySelector('ytd-watch-metadata #title h1, ytd-watch-metadata h1');
      if (h1?.textContent.trim()) return h1.textContent.trim();
    }
    return document.title.replace(/^\(\d+\)\s*/, '').replace(/ - YouTube$/, '').trim() || 'YouTube video';
  }

  function latestFor(videoId) {
    let best = null;
    for (const d of Object.values(downloads)) {
      if (d.videoId !== videoId || d.status === 'cancelled') continue;
      if (!best || d.createdAt > best.createdAt) best = d;
    }
    return best;
  }

  const isActive = (d) => d && ['queued', 'downloading', 'processing'].includes(d.status);

  function loadInfo(video) {
    if (!infoCache.has(video.id)) {
      const p = send({ cmd: 'info', url: video.url }).then((info) => {
        if (info.error) infoCache.delete(video.id);
        return info;
      });
      infoCache.set(video.id, p);
    }
    return infoCache.get(video.id);
  }

  async function checkHelper(force = false) {
    if (helper?.ok && !force) return helper;
    helper = await send({ cmd: 'status' });
    return helper;
  }

  // ------------------------------------------------------- the buttons

  function makeButton(variant) {
    const fill = el('span', { class: 'tubedrop-fill' });
    const label = el('span', { class: 'tubedrop-label', text: 'Download' });
    const btn = el(
      'button',
      {
        class: 'tubedrop-btn',
        type: 'button',
        title: 'Download (Alt+Shift+D)',
        'aria-label': 'Download',
        'aria-haspopup': 'menu',
        'aria-expanded': 'false',
        icon: 'download',
      },
      [],
    );
    btn.prepend(fill);
    btn.append(label);
    const wrap = el('div', {
      class: variant === 'shorts' ? 'tubedrop-wrap tubedrop-shorts' : 'tubedrop-wrap',
      'data-tubedrop': variant,
    });
    wrap.append(btn);
    if (variant === 'shorts') wrap.append(el('div', { class: 'tubedrop-shorts-label', text: 'Download' }));
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      toggleMenu(btn);
    });
    return wrap;
  }

  function injectWatchButton() {
    const metadata = document.querySelector('ytd-watch-metadata');
    const buttons = metadata?.querySelector('#top-level-buttons-computed');
    if (!buttons) return;
    const row = buttons.parentElement;
    if (row.querySelector(':scope > .tubedrop-wrap')) return;
    // Size our button like YouTube's neighbours (36px or the newer 40px).
    const sample = buttons.querySelector('button');
    if (sample && sample.getBoundingClientRect().height >= 39) metadata.setAttribute('tubedrop-tall', '');
    buttons.after(makeButton('watch'));
    updateButtons();
  }

  function injectShortsButton() {
    const bars = [...document.querySelectorAll('reel-action-bar-view-model, ytd-reel-video-renderer[is-active] #actions')];
    for (const bar of bars) {
      if (bar.querySelector(':scope > .tubedrop-wrap')) continue;
      const rect = bar.getBoundingClientRect();
      if (!rect.width || !rect.height) continue;
      const button = makeButton('shorts');
      const pivot = bar.querySelector(':scope > pivot-button-view-model, :scope > #pivot-button');
      if (pivot) pivot.before(button);
      else bar.append(button);
    }
    updateButtons();
  }

  function setButtonState(wrap, d) {
    const btn = wrap.querySelector('.tubedrop-btn');
    const label = wrap.querySelector('.tubedrop-label');
    const shortsLabel = wrap.querySelector('.tubedrop-shorts-label');
    const fill = wrap.querySelector('.tubedrop-fill');
    const icon = btn.querySelector('svg');
    let text = 'Download';
    let state = 'idle';
    let pct = 0;
    if (isActive(d)) {
      state = d.status;
      pct = d.percent || 0;
      text = d.status === 'processing' ? 'Finishing…' : d.status === 'queued' ? 'Starting…' : `${Math.floor(pct)}%`;
    } else if (d?.status === 'done' && d.pageId === PAGE_ID) {
      state = 'done';
      text = 'Downloaded';
    }
    if (btn.dataset.state !== state) {
      btn.dataset.state = state;
      icon.replaceWith(svg(state === 'done' ? 'check' : 'download'));
    }
    label.textContent = text;
    if (shortsLabel) shortsLabel.textContent = state === 'done' ? 'Saved' : text;
    btn.setAttribute('aria-label', text);
    if (wrap.classList.contains('tubedrop-shorts')) fill.style.height = state === 'downloading' ? `${pct}%` : '0';
    else fill.style.width = state === 'downloading' ? `${pct}%` : '0';
  }

  function updateButtons() {
    const video = currentVideo();
    const d = video ? latestFor(video.id) : null;
    for (const wrap of document.querySelectorAll('.tubedrop-wrap')) setButtonState(wrap, d);
  }

  let scheduled = false;
  function ensureButtons() {
    if (scheduled || !alive) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      const video = currentVideo();
      if (!video) return;
      if (video.type === 'watch') injectWatchButton();
      else injectShortsButton();
    });
  }

  // ---------------------------------------------------------------- menu

  function closeMenu() {
    if (!menu) return;
    menu.anchor?.setAttribute('aria-expanded', 'false');
    menu.el.remove();
    menu = null;
  }

  function toggleMenu(anchor) {
    if (menu && menu.anchor === anchor) return closeMenu();
    openMenu(anchor);
  }

  function openMenu(anchor) {
    closeMenu();
    const video = currentVideo();
    if (!video) return;
    if (!anchor || !anchor.isConnected) {
      const visible = [...document.querySelectorAll('.tubedrop-btn')].find((b) => b.getBoundingClientRect().width);
      anchor = visible || null;
    }
    const node = el('div', { class: 'tubedrop-menu', role: 'menu', 'aria-label': 'Download options' });
    document.body.append(node);
    menu = { el: node, anchor, video, info: null, infoError: null, loading: true };
    anchor?.setAttribute('aria-expanded', 'true');
    renderMenu();
    position();
    requestAnimationFrame(() => {
      node.classList.add('tubedrop-open');
      node.querySelector('.tubedrop-item:not([disabled])')?.focus({ preventScroll: true });
    });

    checkHelper().then(() => menu?.video === video && renderMenu());
    loadInfo(video).then((info) => {
      if (menu?.video !== video) return;
      menu.loading = false;
      if (info.error) menu.infoError = info.error;
      else menu.info = info;
      renderMenu(true);
    });
  }

  function position() {
    if (!menu) return;
    const node = menu.el;
    node.style.maxHeight = '';
    const r = menu.anchor?.getBoundingClientRect();
    const w = node.offsetWidth;
    const h = node.offsetHeight;
    let left, top;
    if (!r) {
      left = (innerWidth - w) / 2;
      top = (innerHeight - h) / 2;
    } else if (menu.anchor.closest('.tubedrop-shorts')) {
      // Shorts buttons sit at the right edge: open to the left.
      left = r.left - w - 12;
      top = r.top + r.height / 2 - h / 2;
    } else {
      // Open below the button if it fits, else above, else on the roomier
      // side with the menu scrolling. Never cover the button itself.
      left = r.left;
      const below = innerHeight - r.bottom - 20;
      const above = r.top - 20;
      if (h <= below) top = r.bottom + 8;
      else if (h <= above) top = r.top - h - 8;
      else if (below >= above) {
        node.style.maxHeight = `${below}px`;
        top = r.bottom + 8;
      } else {
        node.style.maxHeight = `${above}px`;
        top = 12;
      }
    }
    node.style.left = `${Math.max(12, Math.min(left, innerWidth - w - 12))}px`;
    node.style.top = `${Math.max(12, Math.min(top, innerHeight - node.offsetHeight - 12))}px`;
  }

  function item({ icon, label, side, badge, last, disabled, onclick, title }) {
    const main = el('span', { class: 'tubedrop-item-main' }, [el('span', { text: label })]);
    if (badge) main.append(el('span', { class: `tubedrop-badge${badge[1] ? ' tubedrop-badge-hd' : ''}`, text: badge[0] }));
    if (last) main.append(el('span', { class: 'tubedrop-last', text: 'last used' }));
    return el(
      'button',
      { class: 'tubedrop-item', role: 'menuitem', type: 'button', disabled, title, icon, onclick },
      [main, side ? el('span', { class: 'tubedrop-item-side', text: side }) : null],
    );
  }

  function choose(choice) {
    const video = menu.video;
    const title = menu.info?.title || currentTitle(video);
    lastChoice = choice;
    chrome.storage.local.set({ lastChoice: choice });
    closeMenu();
    send({
      cmd: 'download',
      url: video.url,
      videoId: video.id,
      title,
      pageId: PAGE_ID,
      ...choice,
    }).then((r) => {
      if (r?.error === 'NOT_INSTALLED') {
        toast('Tubedrop needs its helper app to save videos.', 'Set up', () => send({ cmd: 'openOptions' }));
      } else if (r?.error) toast(`Couldn't start the download: ${r.error}`);
    });
  }

  const sameChoice = (a, b) =>
    a && b && a.kind === b.kind && (a.kind === 'audio' ? a.audioFormat === b.audioFormat : (a.height || null) === (b.height || null));

  function renderMenu(fromInfo = false) {
    if (!menu) return;
    const { el: node, video, info } = menu;
    const focusedIndex = [...node.querySelectorAll('.tubedrop-item')].indexOf(document.activeElement);
    node.textContent = '';
    const d = latestFor(video.id);
    const title = info?.title || currentTitle(video);

    // Header
    const sub = info?.channel || (video.type === 'shorts' ? 'Short' : '');
    node.append(
      el('div', { class: 'tubedrop-menu-head' }, [
        el('div', { class: 'tubedrop-menu-title', text: title }),
        sub ? el('div', { class: 'tubedrop-menu-sub', text: sub }) : null,
      ]),
    );

    // Helper missing
    if (helper && !helper.ok) {
      const missing = helper.error === 'NOT_INSTALLED';
      node.append(
        el('div', { class: 'tubedrop-note' }, [
          missing
            ? 'Tubedrop needs a small helper app on your computer to save videos. It takes a minute to set up.'
            : `The helper isn't responding: ${helper.error}`,
        ]),
        item({ icon: 'gear', label: missing ? 'Set up the helper' : 'Open Tubedrop settings', onclick: () => (closeMenu(), send({ cmd: 'openOptions' })) }),
      );
      position();
      return;
    }

    // Current download
    if (isActive(d)) {
      const speed = d.speed ? `${formatSize(d.speed)}/s` : '';
      const eta = d.eta != null ? `${formatEta(d.eta)} left` : '';
      const status =
        d.status === 'processing' ? 'Finishing up…' : d.status === 'queued' ? 'Starting…' : [`${Math.floor(d.percent || 0)}%`, speed, eta].filter(Boolean).join(' · ');
      node.append(
        el('div', { class: 'tubedrop-section', text: `Downloading ${d.label}` }),
        el('div', { class: 'tubedrop-progress' }, [
          el('div', { class: 'tubedrop-bar' }, [el('div', { style: `width:${d.status === 'downloading' ? d.percent || 0 : d.status === 'processing' ? 100 : 2}%` })]),
          el('div', { class: 'tubedrop-progress-row' }, [
            el('span', { text: status }),
            el('button', { class: 'tubedrop-link', type: 'button', text: 'Cancel', onclick: () => send({ cmd: 'cancel', id: d.id }) }),
          ]),
        ]),
      );
    } else if (d?.status === 'done' && d.path) {
      node.append(
        el('div', { class: 'tubedrop-section', text: `Downloaded · ${d.label}` }),
        item({ icon: 'play', label: 'Open file', onclick: () => (closeMenu(), send({ cmd: 'open', path: d.path })) }),
        item({ icon: 'folder', label: 'Show in folder', onclick: () => (closeMenu(), send({ cmd: 'reveal', path: d.path })) }),
      );
    } else if (d?.status === 'error') {
      node.append(
        el('div', { class: 'tubedrop-note', text: `Last try failed: ${d.error}` }),
        item({ icon: 'retry', label: 'Try again', onclick: () => (closeMenu(), send({ cmd: 'retry', id: d.id })) }),
      );
    }

    // Video qualities
    node.append(el('div', { class: 'tubedrop-section', text: 'Video' }));
    if (info?.isLive) {
      node.append(el('div', { class: 'tubedrop-note', text: "Live streams can be downloaded once they've ended." }));
    } else {
      const qualities = info?.qualities?.length ? info.qualities : null;
      const best = qualities?.[0];
      node.append(
        item({
          icon: 'video',
          label: 'Best quality',
          badge: best ? qualityBadge(best.height) || [`${best.height}p`, false] : null,
          side: best ? `${best.height}p${best.size ? ` · ${formatSize(best.size)}` : ''}` : '',
          last: sameChoice(lastChoice, { kind: 'video', height: null }),
          onclick: () => choose({ kind: 'video', height: null, label: best ? `${best.height}p` : 'Best quality' }),
        }),
      );
      if (qualities) {
        for (const q of qualities.slice(1)) {
          node.append(
            item({
              icon: 'video',
              label: `${q.height}p`,
              badge: qualityBadge(q.height),
              side: formatSize(q.size),
              last: sameChoice(lastChoice, { kind: 'video', height: q.height }),
              onclick: () => choose({ kind: 'video', height: q.height, label: `${q.height}p` }),
            }),
          );
        }
      } else if (menu.loading) {
        node.append(el('div', { class: 'tubedrop-note' }, [el('span', { class: 'tubedrop-spinner', style: 'display:inline-block;vertical-align:middle;margin-right:8px' }), 'Checking available qualities…']));
      } else if (menu.infoError) {
        node.append(el('div', { class: 'tubedrop-note', text: menu.infoError }));
      }
    }

    // Audio
    const audioSide = info?.audioSize ? `≈ ${formatSize(info.audioSize)}` : '';
    node.append(
      el('div', { class: 'tubedrop-section', text: 'Audio only' }),
      item({
        icon: 'audio',
        label: 'MP3',
        side: audioSide,
        last: sameChoice(lastChoice, { kind: 'audio', audioFormat: 'mp3' }),
        onclick: () => choose({ kind: 'audio', audioFormat: 'mp3', label: 'MP3' }),
      }),
      item({
        icon: 'audio',
        label: 'M4A',
        side: audioSide || 'original quality',
        last: sameChoice(lastChoice, { kind: 'audio', audioFormat: 'm4a' }),
        onclick: () => choose({ kind: 'audio', audioFormat: 'm4a', label: 'M4A' }),
      }),
    );

    if (helper?.ok && !helper.status?.ffmpeg) {
      node.append(el('div', { class: 'tubedrop-note', text: 'ffmpeg is not installed, so videos are limited to 360p and audio stays in M4A. See Settings to fix this.' }));
    }

    node.append(
      el('div', { class: 'tubedrop-foot' }, [
        el('button', { class: 'tubedrop-link', type: 'button', text: 'Settings', onclick: () => (closeMenu(), send({ cmd: 'openOptions' })) }),
        el('span', {}, [el('span', { class: 'tubedrop-kbd', text: 'Alt+Shift+D' })]),
      ]),
    );

    position();
    const items = node.querySelectorAll('.tubedrop-item');
    if (focusedIndex >= 0 && items[focusedIndex]) items[focusedIndex].focus({ preventScroll: true });
    else if (fromInfo && node.contains(document.activeElement) === false) items[0]?.focus({ preventScroll: true });
  }

  // Keyboard: arrows move, Escape closes.
  document.addEventListener(
    'keydown',
    (e) => {
      if (!menu) return;
      if (e.key === 'Escape') {
        e.stopPropagation();
        const anchor = menu.anchor;
        closeMenu();
        anchor?.focus();
        return;
      }
      if (!menu.el.contains(document.activeElement) && !['ArrowDown', 'ArrowUp'].includes(e.key)) return;
      const items = [...menu.el.querySelectorAll('.tubedrop-item:not([disabled]), .tubedrop-link')];
      const i = items.indexOf(document.activeElement);
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        const next = e.key === 'ArrowDown' ? (i + 1) % items.length : (i - 1 + items.length) % items.length;
        items[next]?.focus();
      } else if (e.key === 'Home' || e.key === 'End') {
        e.preventDefault();
        items[e.key === 'Home' ? 0 : items.length - 1]?.focus();
      } else if (e.key === ' ' || e.key === 'k' || e.key === 'j' || e.key === 'l' || e.key === 'f' || e.key === 'm') {
        // Keep YouTube's player shortcuts from firing while the menu has focus.
        e.stopPropagation();
      }
    },
    true,
  );

  document.addEventListener(
    'pointerdown',
    (e) => {
      if (menu && !menu.el.contains(e.target) && !menu.anchor?.contains(e.target)) closeMenu();
    },
    true,
  );
  addEventListener('resize', () => position());
  addEventListener('scroll', () => position(), { passive: true });

  // --------------------------------------------------------------- toasts

  function toast(text, action, onAction, ms = 6000) {
    let host = document.querySelector('.tubedrop-toasts');
    if (!host) {
      host = el('div', { class: 'tubedrop-toasts', role: 'status', 'aria-live': 'polite' });
      document.body.append(host);
    }
    const node = el('div', { class: 'tubedrop-toast' }, [el('span', { class: 'tubedrop-toast-text', text })]);
    if (action) {
      node.append(
        el('button', {
          class: 'tubedrop-link',
          type: 'button',
          text: action,
          onclick: () => {
            node.remove();
            onAction();
          },
        }),
      );
    }
    host.append(node);
    setTimeout(() => node.remove(), ms);
  }

  // ------------------------------------------------------ state updates

  function onDownloadsChanged(next) {
    const prev = downloads;
    downloads = next || {};
    for (const d of Object.values(downloads)) {
      const before = prev[d.id];
      if (d.pageId !== PAGE_ID || !before || before.status === d.status) continue;
      if (d.status === 'done') {
        toast(`Saved “${d.title}” (${d.label})`, 'Show in folder', () => send({ cmd: 'reveal', path: d.path }), 8000);
      } else if (d.status === 'error') {
        toast(`Download failed: ${d.error}`, 'Retry', () => send({ cmd: 'retry', id: d.id }), 10000);
      } else if (before.status === 'queued' && d.status === 'downloading') {
        // first progress tick: nothing to say, the button shows it
      }
    }
    for (const d of Object.values(downloads)) {
      if (d.pageId === PAGE_ID && !prev[d.id] && d.status === 'queued') {
        toast(`Downloading “${d.title}” (${d.label})…`, null, null, 3500);
      }
    }
    updateButtons();
    if (menu && !menu.el.contains(document.activeElement)) renderMenu();
    else if (menu) {
      // Only refresh the progress part while the user is navigating the menu.
      const d = latestFor(menu.video.id);
      const bar = menu.el.querySelector('.tubedrop-bar > div');
      if (bar && isActive(d)) {
        bar.style.width = `${d.status === 'processing' ? 100 : d.percent || 0}%`;
        const row = menu.el.querySelector('.tubedrop-progress-row span');
        if (row) row.textContent = d.status === 'processing' ? 'Finishing up…' : `${Math.floor(d.percent || 0)}%${d.eta != null ? ` · ${formatEta(d.eta)} left` : ''}`;
      } else renderMenu();
    }
  }

  function applySettings() {
    document.documentElement.classList.toggle('tubedrop-hide-premium', settings.hidePremiumButton !== false);
  }

  chrome.storage.sync.get(null, (s) => {
    settings = { ...settings, ...s };
    applySettings();
  });
  chrome.storage.local.get('lastChoice', (r) => (lastChoice = r.lastChoice || null));
  chrome.storage.session.get('downloads', (r) => onDownloadsChanged(r?.downloads));

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'session' && changes.downloads) onDownloadsChanged(changes.downloads.newValue);
    if (area === 'sync') {
      for (const [k, v] of Object.entries(changes)) settings[k] = v.newValue;
      applySettings();
    }
  });

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.cmd === 'openMenu') {
      if (menu) closeMenu();
      else openMenu(null);
    }
  });

  // ------------------------------------------------- page life-cycle

  const observer = new MutationObserver(ensureButtons);
  observer.observe(document.documentElement, { childList: true, subtree: true });

  const onNavigate = () => {
    closeMenu();
    ensureButtons();
    updateButtons();
    // Warm the cache so the menu opens with real qualities.
    const video = currentVideo();
    if (!video || settings.prefetch === false) return;
    setTimeout(async () => {
      if (currentVideo()?.id !== video.id) return;
      if ((await checkHelper()).ok) loadInfo(video);
    }, 1500);
  };
  document.addEventListener('yt-navigate-finish', onNavigate);
  addEventListener('popstate', onNavigate);

  function shutdown() {
    if (!alive) return;
    alive = false;
    observer.disconnect();
    closeMenu();
    document.querySelectorAll('.tubedrop-wrap').forEach((n) => n.remove());
  }

  ensureButtons();
  onNavigate();
})();
