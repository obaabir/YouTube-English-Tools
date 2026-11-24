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
  let host, panel, titlebar, frame, bubble, pinBtn, logoBtn, bar;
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
    gear: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>',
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
    /* Compact header: logo icon (opens the slide-out bar) … drag space … minimize, close */
    .titlebar {
      flex: none; height: 30px; display: flex; align-items: center; gap: 4px; padding: 3px 6px 0 9px;
      color: #1a1a1a; font: 600 12px/1 Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      cursor: grab; user-select: none; touch-action: none;
    }
    .titlebar.pinned { cursor: default; }
    .titlebar.dragging { cursor: grabbing; }
    .drag { flex: 1; align-self: stretch; }
    .logo {
      flex: none; width: 24px; height: 24px; border-radius: 50%; border: 0; padding: 0; cursor: pointer;
      display: grid; place-items: center; background: transparent;
      transition: background 250ms ${EASE}, transform 250ms ${EASE};
    }
    .logo:hover { background: rgba(0, 0, 0, .06); }
    .logo.open { background: rgba(225, 29, 46, .10); }
    .logo img { width: 19px; height: 19px; pointer-events: none; }
    /* Slide-out bar: T / V tabs, pin, settings */
    .bar {
      display: flex; align-items: center; gap: 4px; overflow: hidden; white-space: nowrap;
      max-width: 0; opacity: 0; transform: translateX(-6px); pointer-events: none;
      padding: 3px 0; border-radius: 999px;
      transition: max-width 250ms ${EASE}, opacity 250ms ${EASE}, transform 250ms ${EASE}, padding 250ms ${EASE};
    }
    .bar.open {
      max-width: 220px; opacity: 1; transform: none; pointer-events: auto;
      padding: 3px 6px; background: rgba(0, 0, 0, .04);
    }
    .vtab {
      flex: none; width: 28px; height: 24px; border: 0; border-radius: 999px; padding: 0; cursor: pointer;
      background: transparent; color: rgba(26, 26, 26, .55); font: 600 12px/1 Inter, -apple-system, "Segoe UI", sans-serif;
      transition: background 250ms ${EASE}, color 250ms ${EASE};
    }
    .vtab:hover { color: #1a1a1a; background: rgba(0, 0, 0, .05); }
    .vtab.active { background: #e11d2e; color: #fff; }
    .bar .tb { width: 26px; height: 24px; }
    .sep { width: 1px; height: 16px; background: rgba(0, 0, 0, .12); margin: 0 2px; }
    .tb {
      width: 24px; height: 24px; display: grid; place-items: center; border: 0; border-radius: 7px;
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

  function setBar(open) {
    if (!bar) return;
    bar.classList.toggle('open', open);
    logoBtn.classList.toggle('open', open);
    logoBtn.setAttribute('aria-expanded', String(open));
  }

  // Messages to the panel page inside the iframe (tab switch, open settings).
  let panelOrigin = '*';
  try { panelOrigin = new URL(chrome.runtime.getURL('')).origin; } catch {}
  function toPanel(msg) {
    if (frame && frame.contentWindow) frame.contentWindow.postMessage({ source: 'ytet-host', ...msg }, panelOrigin);
  }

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
    logoBtn = el('button', 'logo');
    logoBtn.title = 'English Tools – menu'; logoBtn.setAttribute('aria-label', 'Open menu');
    logoBtn.setAttribute('aria-expanded', 'false');
    const img = el('img'); img.src = logo; img.alt = '';
    logoBtn.append(img);

    bar = el('div', 'bar');
    const tabT = el('button', 'vtab active'); tabT.textContent = 'T'; tabT.dataset.view = 'transcript';
    tabT.title = 'Transcript'; tabT.setAttribute('aria-label', 'Transcript');
    const tabV = el('button', 'vtab'); tabV.textContent = 'V'; tabV.dataset.view = 'vocab';
    tabV.title = 'Vocabulary'; tabV.setAttribute('aria-label', 'Vocabulary');
    pinBtn = el('button', 'tb pin', ICONS.pin);
    const gearBtn = el('button', 'tb gear', ICONS.gear);
    gearBtn.title = 'Settings'; gearBtn.setAttribute('aria-label', 'Settings');
    bar.append(tabT, tabV, el('span', 'sep'), pinBtn, gearBtn);

    const drag = el('div', 'drag');
    const minBtn = el('button', 'tb min', ICONS.min);
    minBtn.title = 'Minimize'; minBtn.setAttribute('aria-label', 'Minimize');
    const closeBtn = el('button', 'tb close', ICONS.close);
    closeBtn.title = 'Close (reopen with the toolbar icon)'; closeBtn.setAttribute('aria-label', 'Close');
    titlebar.append(logoBtn, bar, drag, minBtn, closeBtn);

    frame = el('iframe');
    frame.src = chrome.runtime.getURL('sidepanel/sidepanel.html?overlay=1&theme=light');
    panel.append(titlebar, frame);

    bubble = el('button', 'bubble');
    bubble.title = 'Open English Tools';
    const bimg = el('img'); bimg.src = logo; bimg.alt = 'Open English Tools';
    bubble.append(bimg);

    root.append(style, panel, bubble);
    document.documentElement.append(host);

    logoBtn.addEventListener('click', () => setBar(!bar.classList.contains('open')));
    for (const t of [tabT, tabV]) {
      t.addEventListener('click', () => {
        tabT.classList.toggle('active', t === tabT);
        tabV.classList.toggle('active', t === tabV);
        toPanel({ type: 'view', view: t.dataset.view });
        setBar(false);
      });
    }
    gearBtn.addEventListener('click', () => { toPanel({ type: 'settings' }); setBar(false); });
    // Collapse the bar on any click outside it (page or panel iframe → window loses focus).
    root.addEventListener('pointerdown', (e) => {
      if (!e.composedPath().some((n) => n === bar || n === logoBtn)) setBar(false);
    });
    document.addEventListener('pointerdown', (e) => { if (e.target !== host) setBar(false); }, true);
    window.addEventListener('blur', () => setBar(false));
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
