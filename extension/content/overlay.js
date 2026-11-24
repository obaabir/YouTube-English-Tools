// Floating glass overlay on YouTube watch pages.
// • position: fixed over the recommendations column. The page itself is never resized.
// • Draggable by its title bar; last position is remembered (chrome.storage.local).
// • Pin (locks the position), minimize (collapses to a round icon), close (hides until reopened).
// The panel UI is the extension page sidepanel/sidepanel.html inside an iframe.
(() => {
  'use strict';
  const STORE_KEY = 'overlayUi';
  const TOP = 64;      // just below YouTube's header
  const MARGIN = 8;
  const Z = 2147483000; // above YouTube's own layers
  let host, panel, titlebar, frame, bubble, pinBtn;
  let ui = { minimized: false, pinned: false, pos: null }; // pos = {x, y} (left/top in px)
  let closed = false;   // close = hidden until next video or toolbar click (not saved)

  const isWatch = () => location.pathname === '/watch';
  // After the extension is reloaded/updated, this old copy keeps running in open tabs but can no
  // longer use chrome.* ("Extension context invalidated"). Detect that and remove the stale panel.
  const alive = () => { try { return !!(chrome.runtime && chrome.runtime.id); } catch { return false; } };
  function retireIfDead() {
    if (alive()) return false;
    clearInterval(placeTimer);
    if (host) host.remove();
    return true;
  }
  const save = () => {
    if (retireIfDead()) return;
    try { chrome.storage.local.set({ [STORE_KEY]: ui }).catch(() => {}); } catch {}
  };
  let placeTimer = null;
  const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), Math.max(lo, hi));

  const ICONS = {
    pin: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 17v5"/><path d="M9 3h6l-1 6 3 3v2H7v-2l3-3z"/></svg>',
    min: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M5 12h14"/></svg>',
    close: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>'
  };

  const EASE = 'cubic-bezier(0.25, 0.46, 0.45, 0.94)';
  const CSS = `
    :host { all: initial; }
    .panel, .bubble {
      position: fixed; z-index: ${Z};
      background: rgba(242, 240, 239, .85);
      -webkit-backdrop-filter: blur(20px) saturate(140%);
      backdrop-filter: blur(20px) saturate(140%);
      border: 1px solid rgba(255, 255, 255, .7);
      box-shadow: 0 18px 50px rgba(0, 0, 0, .18), 0 2px 8px rgba(0, 0, 0, .06), inset 0 1px 0 rgba(255, 255, 255, .8);
    }
    /* Solid fallback when backdrop-filter is unsupported */
    @supports not ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px))) {
      .panel, .bubble { background: #F2F0EF; }
    }
    .panel {
      border-radius: 16px; overflow: hidden; display: flex; flex-direction: column;
      transform-origin: top right; animation: panelIn 320ms ${EASE};
    }
    @keyframes panelIn { from { opacity: 0; transform: translateY(-8px) scale(.97); } to { opacity: 1; transform: none; } }
    @keyframes bubbleIn { from { opacity: 0; transform: scale(.6); } to { opacity: 1; transform: none; } }
    .titlebar {
      flex: none; height: 42px; display: flex; align-items: center; gap: 8px; padding: 0 6px 0 12px;
      color: #1a1a1a; font: 600 13px/1 Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      border-bottom: 1px solid rgba(0, 0, 0, .07); cursor: grab; user-select: none; touch-action: none;
    }
    .titlebar.pinned { cursor: default; }
    .titlebar.dragging { cursor: grabbing; }
    .titlebar img { width: 22px; height: 22px; pointer-events: none; }
    .title { flex: 1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; letter-spacing: .01em; }
    .tb {
      width: 28px; height: 28px; display: grid; place-items: center; border: 0; border-radius: 8px;
      background: transparent; color: rgba(26, 26, 26, .55); cursor: pointer; padding: 0;
      transition: background 250ms ${EASE}, color 250ms ${EASE};
    }
    .tb:hover { background: rgba(0, 0, 0, .06); color: #1a1a1a; }
    .tb.on { color: #e11d2e; }
    .tb.close:hover { background: #e11d2e; color: #fff; }
    iframe { flex: 1; border: 0; width: 100%; min-height: 0; background: transparent; color-scheme: light; }
    .panel.dragging iframe { pointer-events: none; }
    .bubble {
      width: 52px; height: 52px; border-radius: 50%; padding: 0; cursor: pointer;
      display: grid; place-items: center; animation: bubbleIn 300ms ${EASE};
      transition: transform 250ms ${EASE};
    }
    .bubble:hover { transform: scale(1.08); }
    .bubble img { width: 32px; height: 32px; }
    .hidden { display: none !important; }
  `;

  function el(tag, cls, html) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (html) e.innerHTML = html; // only our own static SVG strings
    return e;
  }

  function build() {
    host = document.createElement('div');
    host.id = 'ytet-overlay-host';
    const root = host.attachShadow({ mode: 'closed' });
    const style = el('style');
    style.textContent = CSS;
    const logo = chrome.runtime.getURL('icons/logo.svg');

    panel = el('div', 'panel');
    titlebar = el('div', 'titlebar');
    const img = el('img'); img.src = logo; img.alt = '';
    const title = el('span', 'title'); title.textContent = 'English Tools';
    pinBtn = el('button', 'tb pin', ICONS.pin);
    const minBtn = el('button', 'tb min', ICONS.min);
    minBtn.title = 'Minimize'; minBtn.setAttribute('aria-label', 'Minimize');
    const closeBtn = el('button', 'tb close', ICONS.close);
    closeBtn.title = 'Close (reopen with the toolbar icon)'; closeBtn.setAttribute('aria-label', 'Close');
    titlebar.append(img, title, pinBtn, minBtn, closeBtn);

    frame = el('iframe');
    frame.src = chrome.runtime.getURL('sidepanel/sidepanel.html?overlay=1&theme=light');
    panel.append(titlebar, frame);

    bubble = el('button', 'bubble');
    bubble.title = 'Open English Tools';
    const bimg = el('img'); bimg.src = logo; bimg.alt = 'Open English Tools';
    bubble.append(bimg);

    root.append(style, panel, bubble);
    document.documentElement.append(host);

    pinBtn.addEventListener('click', () => { ui.pinned = !ui.pinned; save(); update(); });
    minBtn.addEventListener('click', () => setMinimized(true));
    closeBtn.addEventListener('click', () => { closed = true; update(); });
    bubble.addEventListener('click', () => setMinimized(false));
    enableDrag();
  }

  // ---------- size & position ----------
  function defaultBox() {
    const sec = document.querySelector('ytd-watch-flexy #secondary');
    const r = sec && sec.getBoundingClientRect();
    let width = 400, right = 16;
    if (r && r.width >= 300 && r.left > innerWidth / 2) { // recommendations column beside the video
      width = Math.min(r.width, 480);
      right = Math.max(MARGIN, innerWidth - r.right);
    }
    return { width, x: innerWidth - right - width, y: TOP };
  }

  function place() {
    if (!host) return;
    const d = defaultBox();
    const width = Math.min(d.width, innerWidth - 2 * MARGIN);
    const x = clamp(ui.pos ? ui.pos.x : d.x, MARGIN, innerWidth - width - MARGIN);
    const y = clamp(ui.pos ? ui.pos.y : d.y, MARGIN, innerHeight - 160);
    const height = Math.max(240, Math.min(innerHeight - TOP - 12, innerHeight - y - 12));
    Object.assign(panel.style, { left: x + 'px', top: y + 'px', width: width + 'px', height: height + 'px' });
    Object.assign(bubble.style, { top: TOP + 'px', right: '16px' }); // minimized icon: top-right corner
  }

  function enableDrag() {
    let start = null;
    titlebar.addEventListener('pointerdown', (e) => {
      if (ui.pinned || e.button !== 0 || e.target.closest('button')) return;
      const r = panel.getBoundingClientRect();
      start = { dx: e.clientX - r.left, dy: e.clientY - r.top };
      titlebar.setPointerCapture(e.pointerId);
      titlebar.classList.add('dragging');
      panel.classList.add('dragging');
      e.preventDefault();
    });
    titlebar.addEventListener('pointermove', (e) => {
      if (!start) return;
      const w = panel.offsetWidth;
      const x = clamp(e.clientX - start.dx, MARGIN, innerWidth - w - MARGIN);
      const y = clamp(e.clientY - start.dy, MARGIN, innerHeight - 160);
      panel.style.left = x + 'px';
      panel.style.top = y + 'px';
    });
    const end = () => {
      if (!start) return;
      start = null;
      titlebar.classList.remove('dragging');
      panel.classList.remove('dragging');
      ui.pos = { x: parseFloat(panel.style.left), y: parseFloat(panel.style.top) };
      save();
      place(); // recompute height for the new top
    };
    titlebar.addEventListener('pointerup', end);
    titlebar.addEventListener('pointercancel', end);
  }

  // ---------- visibility ----------
  function update() {
    if (!isWatch()) { if (host) host.style.display = 'none'; return; }
    if (!host) build();
    host.style.display = closed || document.fullscreenElement ? 'none' : '';
    panel.classList.toggle('hidden', ui.minimized);
    bubble.classList.toggle('hidden', !ui.minimized);
    titlebar.classList.toggle('pinned', ui.pinned);
    pinBtn.classList.toggle('on', ui.pinned);
    pinBtn.title = ui.pinned ? 'Unpin (allow dragging)' : 'Pin (lock position)';
    pinBtn.setAttribute('aria-label', pinBtn.title);
    place();
  }

  function setMinimized(v) {
    ui.minimized = v;
    save();
    update();
  }

  // Toolbar icon: reopen if closed, otherwise toggle minimized.
  chrome.runtime.onMessage.addListener((msg) => {
    if (!msg || msg.type !== 'toggleOverlay' || !isWatch()) return;
    if (closed) { closed = false; ui.minimized = false; save(); update(); }
    else setMinimized(!ui.minimized);
  });

  document.addEventListener('yt-navigate-finish', () => { if (retireIfDead()) return; closed = false; update(); });
  document.addEventListener('fullscreenchange', () => { if (!retireIfDead()) update(); });
  window.addEventListener('resize', place);
  placeTimer = setInterval(() => {
    if (retireIfDead()) return;
    if (host && host.style.display !== 'none') place();
  }, 1500);

  const start = async () => {
    try {
      const saved = (await chrome.storage.local.get(STORE_KEY))[STORE_KEY];
      if (saved) ui = { ...ui, ...saved };
    } catch {
      if (retireIfDead()) return; // stale copy after an extension reload
    }
    update();
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
