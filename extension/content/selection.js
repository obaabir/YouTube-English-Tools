// Runs on every website (top frame). Deliberately tiny:
//   • watches for a finished text selection (mouseup)
//   • shows a small red "E" (Explain) button next to it — nothing else happens until it is clicked
//   • on click, hands the text (and the sentence around it) to overlay.js, which opens the panel
// It never explains automatically, never blocks copy, and never touches page styles (closed shadow DOM).
(() => {
  'use strict';
  if (globalThis.__etSelectionLoaded) return;
  globalThis.__etSelectionLoaded = true;

  const EASE = 'cubic-bezier(0.25, 0.46, 0.45, 0.94)';
  const SIZE = 28;
  let host = null;
  let btn = null;
  let current = null; // { text, context, url, title }

  const alive = () => { try { return !!(chrome.runtime && chrome.runtime.id); } catch { return false; } };

  function build() {
    host = document.createElement('div');
    host.id = 'english-tools-select-host';
    const root = host.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = `
      :host { all: initial; }
      .btn {
        position: fixed; z-index: 2147483001; width: ${SIZE}px; height: ${SIZE}px; padding: 0; margin: 0;
        border-radius: 50%; border: 0; cursor: pointer;
        background: #e11d2e; color: #fff; font: 700 14px/1 Inter, -apple-system, "Segoe UI", Arial, sans-serif;
        box-shadow: 0 4px 12px rgba(0, 0, 0, .18);
        display: grid; place-items: center;
        opacity: 0; transform: scale(.85); pointer-events: none;
        transition: opacity 150ms ease-in, transform 150ms ease-in;
      }
      .btn.show {
        opacity: 1; transform: none; pointer-events: auto;
        transition: opacity 200ms ${EASE}, transform 200ms ${EASE};
      }
      .btn:hover { transform: scale(1.08); }
    `;
    btn = document.createElement('button');
    btn.className = 'btn';
    btn.type = 'button';
    btn.title = 'Explain (English Tools) – drag to move it, right-click to put it back next to the selection';
    btn.setAttribute('aria-label', 'Explain the selected text with English Tools');
    btn.textContent = 'E';
    root.append(style, btn);
    (document.body || document.documentElement).append(host);

    // Keep the page's selection alive while clicking the icon.
    btn.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); });
    enableDrag();
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (justDragged) { justDragged = false; return; } // end of a drag, not a click
      const req = current;
      hide();
      if (!req || !alive()) return;
      const api = globalThis.__englishTools;
      if (api && typeof api.explain === 'function') api.explain(req);
    });
  }

  // ---------- movable E button: once dragged, it always appears at that spot ----------
  const POS_KEY = 'eButtonPos';
  let fixedPos = null;      // {x, y} in the window, or null = next to the selection
  let posLoaded = false;
  let justDragged = false;
  async function loadPos() {
    if (posLoaded) return;
    posLoaded = true;
    try {
      const v = (await chrome.storage.local.get(POS_KEY))[POS_KEY];
      if (v && Number.isFinite(v.x) && Number.isFinite(v.y)) fixedPos = v;
    } catch {}
  }
  function savePos() {
    try { chrome.storage.local.set({ [POS_KEY]: fixedPos }).catch(() => {}); } catch {}
  }
  function enableDrag() {
    let start = null;
    let moved = false;
    btn.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const r = btn.getBoundingClientRect();
      start = { dx: e.clientX - r.left, dy: e.clientY - r.top, x: e.clientX, y: e.clientY };
      moved = false;
      btn.setPointerCapture(e.pointerId);
    });
    btn.addEventListener('pointermove', (e) => {
      if (!start) return;
      if (!moved && Math.hypot(e.clientX - start.x, e.clientY - start.y) < 4) return; // tiny wobble = click
      moved = true;
      btn.style.cursor = 'grabbing';
      btn.style.left = Math.min(Math.max(4, e.clientX - start.dx), innerWidth - SIZE - 4) + 'px';
      btn.style.top = Math.min(Math.max(4, e.clientY - start.dy), innerHeight - SIZE - 4) + 'px';
    });
    const end = () => {
      if (!start) return;
      start = null;
      btn.style.cursor = '';
      if (moved) {
        fixedPos = { x: parseFloat(btn.style.left), y: parseFloat(btn.style.top) };
        savePos();
        justDragged = true;               // swallow the click that follows the drag
        setTimeout(() => { justDragged = false; }, 300);
      }
    };
    btn.addEventListener('pointerup', end);
    btn.addEventListener('pointercancel', end);
    // Right-click: forget the saved spot → appear next to the selection again.
    btn.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      fixedPos = null;
      savePos();
      check();
    });
  }

  /** At least 2 characters and at least one letter (not only numbers/whitespace/symbols). */
  function usableText(raw) {
    const s = String(raw || '').replace(/\s+/g, ' ').trim();
    if (s.length < 2 || !/\p{L}/u.test(s)) return null;
    return s.slice(0, 500);
  }

  /** The text around the selection (its paragraph, trimmed) so words are explained in context. */
  function contextOf(range, text) {
    let node = range.commonAncestorContainer;
    if (node && node.nodeType !== 1) node = node.parentElement;
    const block = node && node.closest && node.closest('p, li, td, th, dd, blockquote, h1, h2, h3, h4, h5, h6, figcaption, article, section, div');
    const full = ((block || node) && (block || node).textContent || '').replace(/\s+/g, ' ').trim();
    if (!full || full === text) return '';
    const i = full.indexOf(text.slice(0, 40));
    if (i < 0) return full.slice(0, 400);
    return full.slice(Math.max(0, i - 200), i + text.length + 200);
  }

  function show(x, y) {
    if (!host || !host.isConnected) build();
    if (fixedPos) { x = fixedPos.x; y = fixedPos.y; } // user put the button somewhere: always use that spot
    const left = Math.min(Math.max(4, x), innerWidth - SIZE - 4);
    const top = Math.min(Math.max(4, y), innerHeight - SIZE - 4);
    btn.style.left = left + 'px';
    btn.style.top = top + 'px';
    requestAnimationFrame(() => btn.classList.add('show'));
  }
  function hide() {
    if (btn) btn.classList.remove('show');
    current = null;
  }

  async function check() {
    if (!alive()) { hide(); return; }
    await loadPos();
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) { hide(); return; }
    const text = usableText(sel.toString());
    if (!text) { hide(); return; }
    const range = sel.getRangeAt(sel.rangeCount - 1);
    // Place the icon just right of where the selection ends.
    const end = range.cloneRange();
    end.collapse(sel.focusNode === range.startContainer && sel.focusOffset === range.startOffset);
    let rect = end.getClientRects()[0];
    if (!rect) { const rs = range.getClientRects(); rect = rs[rs.length - 1] || range.getBoundingClientRect(); }
    if (!rect || (!rect.width && !rect.height && !rect.top && !rect.left)) { hide(); return; }
    current = { text, context: contextOf(range, text), url: location.href, title: document.title };
    show(rect.right + 6, rect.top + rect.height / 2 - SIZE / 2);
  }

  const fromOurIcon = (e) => host && e.composedPath && e.composedPath().includes(host);

  document.addEventListener('mouseup', (e) => {
    if (e.button !== 0 || fromOurIcon(e)) return;
    setTimeout(check, 10); // let the browser finish updating the selection
  }, { passive: true, capture: true });
  document.addEventListener('mousedown', (e) => { if (!fromOurIcon(e)) hide(); }, { passive: true, capture: true });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hide(); }, { passive: true, capture: true });
  document.addEventListener('selectionchange', () => {
    const sel = window.getSelection();
    if (current && (!sel || sel.isCollapsed)) hide();
  }, { passive: true });
  window.addEventListener('scroll', () => { if (!fixedPos) hide(); }, { passive: true, capture: true }); // a placed button stays put
  window.addEventListener('resize', hide, { passive: true });
})();
