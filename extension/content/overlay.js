// Floating glass panel ("English Tools").
// • YouTube watch pages: shown automatically over the recommendations column (as before).
// • Every other page: dormant — nothing is built until the user clicks the selection icon
//   (selection.js) or the toolbar icon. × removes it from the page again.
// • position: fixed. The page itself is never resized.
// • Draggable by its title bar; last position is remembered (chrome.storage.local).
// • Pin (locks the position), minimize (collapses to a round icon), close (hides until reopened).
// The panel UI is the extension page sidepanel/sidepanel.html inside an iframe.
(() => {
  'use strict';
  if (globalThis.__etOverlayLoaded) return;
  globalThis.__etOverlayLoaded = true;
  const STORE_KEY = 'overlayUi';
  // (__etTestYouTube: only for the local demo page — real pages can't reach this isolated-world global)
  const IS_YT = /(^|\.)youtube\.com$/.test(location.hostname) || globalThis.__etTestYouTube === true;
  const TOP = 64;      // just below YouTube's header
  const MARGIN = 8;
  const Z = 2147483000; // above YouTube's own layers
  let host, panel, titlebar, frame, bubble, pinBtn, logoBtn, bar, audioBtn, tabs = [];
  let ui = { minimized: false, pinned: false, pos: null, bubblePos: null }; // pos / bubblePos = {x, y} (left/top in px)
  let closed = false;   // close = hidden until next video or toolbar click (not saved)
  let activated = false; // opened by the selection icon / toolbar icon (needed outside YouTube watch pages)
  let uiLoaded = false;
  let activeView = null; // 'transcript' | 'vocab' | 'prompt'
  let panelReady = false;
  let frameSite = null;  // 'yt' (watch page: transcript) or 'web' (everything else)
  let outbox = [];       // messages for the panel page, sent once it says "ready"

  const isWatch = () => IS_YT && location.pathname === '/watch';
  const shouldShow = () => isWatch() || activated;
  const topGap = () => (IS_YT ? TOP : 16);
  // After the extension is reloaded/updated, this old copy keeps running in open tabs but can no
  // longer use chrome.* ("Extension context invalidated"). Detect that and remove the stale panel.
  const alive = () => { try { return !!(chrome.runtime && chrome.runtime.id); } catch { return false; } };
  function retireIfDead() {
    if (alive()) return false;
    clearInterval(placeTimer);
    if (host) host.remove();
    host = null;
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
    phones: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 18v-6a9 9 0 0 1 18 0v6"/><path d="M21 19a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3zM3 19a2 2 0 0 0 2 2h1a2 2 0 0 0 2-2v-3a2 2 0 0 0-2-2H3z"/></svg>',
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
      flex: none; height: 12px; display: flex; align-items: center; gap: 3px; padding: 0 6px 0 8px; /* thin bezel strip (≈ side gap) with tiny icons */
      color: #1a1a1a; font: 600 12px/1 Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      cursor: grab; user-select: none; touch-action: none;
    }
    .titlebar.pinned { cursor: default; }
    .titlebar.dragging { cursor: grabbing; }
    .drag { flex: 1; align-self: stretch; }
    .logo {
      flex: none; width: 12px; height: 12px; border-radius: 50%; border: 0; padding: 0; cursor: pointer;
      display: grid; place-items: center; background: transparent;
      transition: background 250ms ${EASE}, transform 250ms ${EASE};
    }
    .logo:hover { background: rgba(0, 0, 0, .06); }
    .logo.open { background: rgba(225, 29, 46, .10); }
    .logo img { width: 12px; height: 12px; pointer-events: none; }
    /* Slide-out bar: T / V tabs, pin, settings */
    .bar {
      display: flex; align-items: center; gap: 4px; overflow: hidden; white-space: nowrap;
      max-width: 0; opacity: 0; transform: translateX(-6px); pointer-events: none;
      padding: 3px 0; border-radius: 999px;
      transition: max-width 250ms ${EASE}, opacity 250ms ${EASE}, transform 250ms ${EASE}, padding 250ms ${EASE};
    }
    .tb svg { width: 10px; height: 10px; }
    .bar.open {
      max-width: 260px; opacity: 1; transform: none; pointer-events: auto;
      padding: 0 4px; background: rgba(0, 0, 0, .04);
    }
    .vtab {
      flex: none; width: 18px; height: 12px; border: 0; border-radius: 999px; padding: 0; cursor: pointer;
      background: transparent; color: rgba(26, 26, 26, .55); font: 600 9px/1 Inter, -apple-system, "Segoe UI", sans-serif;
      transition: background 250ms ${EASE}, color 250ms ${EASE};
    }
    .vtab:hover { color: #1a1a1a; background: rgba(0, 0, 0, .05); }
    .vtab.active { background: #e11d2e; color: #fff; }
    .bar .tb { width: 16px; height: 12px; }
    .sep { width: 1px; height: 16px; background: rgba(0, 0, 0, .12); margin: 0 2px; }
    .tb {
      width: 14px; height: 12px; display: grid; place-items: center; border: 0; border-radius: 4px;
      background: transparent; color: rgba(26, 26, 26, .55); cursor: pointer; padding: 0;
      transition: background 250ms ${EASE}, color 250ms ${EASE};
    }
    .tb:hover { background: rgba(0, 0, 0, .06); color: #1a1a1a; }
    .tb.on { color: #e11d2e; }
    .tb.audio.listening { color: #16a34a; }        /* 🎧 ON: green, no glow */
    .tb.audio.listening:hover { color: #15803d; }
    .tb.close:hover { background: #e11d2e; color: #fff; }
    iframe { flex: 1; border: 0; width: 100%; min-height: 0; background: transparent; color-scheme: light; }
    .panel.dragging iframe { pointer-events: none; }
    .bubble {
      width: 32px; height: 32px; border-radius: 50%; padding: 0; cursor: grab; touch-action: none;
      display: grid; place-items: center; animation: bubbleIn 300ms ${EASE};
      transition: transform 250ms ${EASE};
    }
    .bubble:hover { transform: scale(1.08); }
    .bubble img { width: 19px; height: 19px; pointer-events: none; }
    .bubble.dragging { cursor: grabbing; }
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
    if (!panelReady) { outbox.push(msg); return; } // panel page still loading
    if (frame && frame.contentWindow) frame.contentWindow.postMessage({ source: 'ytet-host', ...msg }, panelOrigin);
  }
  const pageInfo = () => ({ type: 'page', url: location.href, title: document.title, site: IS_YT ? 'yt' : 'web' });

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
    const tabP = el('button', 'vtab'); tabP.textContent = 'P'; tabP.dataset.view = 'prompt';
    tabP.title = 'Prompt – explain any text'; tabP.setAttribute('aria-label', 'Prompt');
    tabs = [tabT, tabV, tabP];
    pinBtn = el('button', 'tb pin', ICONS.pin);
    const gearBtn = el('button', 'tb gear', ICONS.gear);
    gearBtn.title = 'Settings'; gearBtn.setAttribute('aria-label', 'Settings');
    bar.append(tabT, tabV, tabP, el('span', 'sep'), pinBtn, gearBtn);

    const drag = el('div', 'drag');
    // 🎧 audio listening toggle (YouTube videos only). State + tooltip come from the panel.
    audioBtn = el('button', 'tb audio', ICONS.phones);
    audioBtn.title = 'Audio listening: off – click to build subtitles from the video\'s audio';
    audioBtn.setAttribute('aria-label', audioBtn.title);
    audioBtn.setAttribute('aria-pressed', 'false');
    const minBtn = el('button', 'tb min', ICONS.min);
    minBtn.title = 'Minimize'; minBtn.setAttribute('aria-label', 'Minimize');
    const closeBtn = el('button', 'tb close', ICONS.close);
    closeBtn.title = 'Close (reopen with the toolbar icon)'; closeBtn.setAttribute('aria-label', 'Close');
    titlebar.append(logoBtn, bar, drag, audioBtn, minBtn, closeBtn);

    frame = el('iframe');
    panelReady = false;
    frameSite = isWatch() ? 'yt' : 'web';
    audioBtn.classList.toggle('hidden', frameSite !== 'yt');
    frame.src = chrome.runtime.getURL('sidepanel/sidepanel.html?overlay=1&theme=light&site=' + frameSite);
    panel.append(titlebar, frame);

    bubble = el('button', 'bubble');
    bubble.title = 'Open English Tools';
    const bimg = el('img'); bimg.src = logo; bimg.alt = 'Open English Tools';
    bubble.append(bimg);

    root.append(style, panel, bubble);
    document.documentElement.append(host);

    logoBtn.addEventListener('click', () => setBar(!bar.classList.contains('open')));
    for (const t of tabs) {
      t.addEventListener('click', () => { setView(t.dataset.view); setBar(false); });
    }
    setView(activeView || (isWatch() ? 'transcript' : 'prompt'));
    gearBtn.addEventListener('click', () => { toPanel({ type: 'settings' }); setBar(false); });
    audioBtn.addEventListener('click', () => toPanel({ type: 'audioToggle' }));
    // Collapse the bar on any click outside it (page or panel iframe → window loses focus).
    root.addEventListener('pointerdown', (e) => {
      if (!e.composedPath().some((n) => n === bar || n === logoBtn)) setBar(false);
    });
    document.addEventListener('pointerdown', (e) => { if (e.target !== host) setBar(false); }, true);
    window.addEventListener('blur', () => setBar(false));
    pinBtn.addEventListener('click', () => { ui.pinned = !ui.pinned; save(); update(); });
    minBtn.addEventListener('click', () => setMinimized(true));
    closeBtn.addEventListener('click', () => {
      if (isWatch()) { closed = true; update(); return; }
      // Outside YouTube: remove the panel from the page until it is opened again.
      activated = false;
      teardown();
    });
    enableBubbleDrag(); // drag to move; a plain click opens the panel again
    enableDrag();
    clearInterval(placeTimer);
    placeTimer = setInterval(() => {
      if (retireIfDead()) return;
      if (host && host.style.display !== 'none') place();
    }, 1500);
  }

  function teardown() {
    clearInterval(placeTimer);
    if (host) host.remove();
    host = null; frame = null; panelReady = false; outbox = []; activeView = null;
  }

  function setView(view) {
    activeView = view;
    for (const t of tabs) t.classList.toggle('active', t.dataset.view === view);
    toPanel({ type: 'view', view });
  }

  // The panel page announces it has loaded → deliver queued messages.
  window.addEventListener('message', (e) => {
    if (!frame || e.source !== frame.contentWindow) return;
    if (!e.data || e.data.source !== 'ytet-panel') return;
    if (e.data.type === 'audio' && audioBtn) { // 🎧 state from the panel
      const on = e.data.on === true;
      audioBtn.classList.toggle('listening', on);
      audioBtn.setAttribute('aria-pressed', String(on));
      audioBtn.title = typeof e.data.title === 'string' && e.data.title ? e.data.title.slice(0, 300)
        : (on ? 'Audio listening: on' : 'Audio listening: off');
      audioBtn.setAttribute('aria-label', audioBtn.title);
      return;
    }
    if (e.data.type === 'view') { // Back button inside the panel: mark the matching T / V / P tab
      activeView = e.data.view;
      for (const t of tabs) t.classList.toggle('active', t.dataset.view === activeView);
      return;
    }
    if (e.data.type !== 'ready') return;
    panelReady = true;
    const queued = outbox;
    outbox = [];
    toPanel(pageInfo());
    queued.forEach(toPanel);
  });

  // ---------- size & position ----------
  function defaultBox() {
    const sec = document.querySelector('ytd-watch-flexy #secondary');
    const r = sec && sec.getBoundingClientRect();
    let width = 400, right = 16;
    if (r && r.width >= 300 && r.left > innerWidth / 2) { // recommendations column beside the video
      width = Math.min(r.width, 480);
      right = Math.max(MARGIN, innerWidth - r.right);
    }
    return { width, x: innerWidth - right - width, y: topGap() };
  }

  function place() {
    if (!host) return;
    const d = defaultBox();
    const width = Math.min(d.width, innerWidth - 2 * MARGIN);
    const x = clamp(ui.pos ? ui.pos.x : d.x, MARGIN, innerWidth - width - MARGIN);
    const y = clamp(ui.pos ? ui.pos.y : d.y, MARGIN, innerHeight - 160);
    const height = Math.max(240, Math.min(innerHeight - topGap() - 12, innerHeight - y - 12));
    Object.assign(panel.style, { left: x + 'px', top: y + 'px', width: width + 'px', height: height + 'px' });
    if (bubbleDragging) { /* being moved right now: leave it where the mouse is */ }
    else if (ui.bubblePos) { // where the user dragged the minimized icon (kept on screen)
      const bx = clamp(ui.bubblePos.x, MARGIN, innerWidth - 32 - MARGIN);
      const by = clamp(ui.bubblePos.y, MARGIN, innerHeight - 32 - MARGIN);
      Object.assign(bubble.style, { left: bx + 'px', top: by + 'px', right: 'auto' });
    } else {
      Object.assign(bubble.style, { top: topGap() + 'px', right: '16px', left: 'auto' }); // default: top-right corner
    }
  }

  let bubbleDragging = false;
  function enableBubbleDrag() {
    let start = null;
    let moved = false;
    bubble.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const r = bubble.getBoundingClientRect();
      start = { dx: e.clientX - r.left, dy: e.clientY - r.top, x: e.clientX, y: e.clientY };
      moved = false;
      bubbleDragging = true;
      bubble.setPointerCapture(e.pointerId);
      e.preventDefault();
    });
    bubble.addEventListener('pointermove', (e) => {
      if (!start) return;
      if (!moved && Math.hypot(e.clientX - start.x, e.clientY - start.y) < 4) return; // small wobble = click
      moved = true;
      bubble.classList.add('dragging');
      const x = clamp(e.clientX - start.dx, MARGIN, innerWidth - 32 - MARGIN);
      const y = clamp(e.clientY - start.dy, MARGIN, innerHeight - 32 - MARGIN);
      Object.assign(bubble.style, { left: x + 'px', top: y + 'px', right: 'auto' });
    });
    const end = () => {
      if (!start) return;
      start = null;
      bubbleDragging = false;
      bubble.classList.remove('dragging');
      if (moved) {
        ui.bubblePos = { x: parseFloat(bubble.style.left), y: parseFloat(bubble.style.top) };
        save();
      } else {
        setMinimized(false); // plain click: open the panel
      }
    };
    bubble.addEventListener('pointerup', end);
    bubble.addEventListener('pointercancel', () => { start = null; bubbleDragging = false; bubble.classList.remove('dragging'); });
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
    if (!shouldShow()) { if (host) host.style.display = 'none'; return; }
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

  async function loadUi() {
    if (uiLoaded) return;
    uiLoaded = true;
    try {
      const saved = (await chrome.storage.local.get(STORE_KEY))[STORE_KEY];
      if (saved) ui = { ...ui, ...saved };
    } catch {
      retireIfDead();
    }
  }

  /** Open (or un-minimize) the panel. */
  async function open() {
    if (retireIfDead()) return;
    await loadUi();
    activated = true;
    closed = false;
    if (ui.minimized) { ui.minimized = false; save(); }
    update();
  }

  // Toolbar icon: open it here (any site), otherwise toggle minimized.
  chrome.runtime.onMessage.addListener((msg) => {
    if (!msg || msg.type !== 'toggleOverlay') return;
    if (!host || host.style.display === 'none' || closed) { open(); return; }
    setMinimized(!ui.minimized);
  });

  // Called by selection.js when the user clicks the selection icon.
  globalThis.__englishTools = {
    async explain(req) {
      await open();
      if (!host) return;
      setView('prompt');
      toPanel(pageInfo());
      toPanel({ type: 'explain', text: req.text, context: req.context || '', url: req.url || location.href, title: req.title || document.title });
    }
  };

  document.addEventListener('yt-navigate-finish', () => {
    if (retireIfDead()) return;
    closed = false;
    // Opened on YouTube's home/search page and now on a video (or the reverse): rebuild in the right mode.
    if (host && frameSite !== (isWatch() ? 'yt' : 'web')) teardown();
    update();
    if (host) toPanel(pageInfo());
  });
  document.addEventListener('fullscreenchange', () => { if (host && !retireIfDead()) update(); });
  window.addEventListener('resize', () => { if (host) place(); });
  // YouTube: restore the saved panel state and show it on watch pages (as before).
  // Other sites: do nothing at all until open() is called.
  const start = async () => {
    await loadUi();
    if (!retireIfDead()) update();
  };
  if (IS_YT) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
    else start();
  }
})();
