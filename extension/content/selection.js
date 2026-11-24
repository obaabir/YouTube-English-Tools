// Runs on every website (top frame). Deliberately tiny:
//   • watches for a finished text selection (mouseup)
//   • shows a small round logo icon next to it — nothing else happens until the icon is clicked
//   • on click, hands the text (and the sentence around it) to overlay.js, which opens the panel
// It never explains automatically, never blocks copy, and never touches page styles (closed shadow DOM).
(() => {
  'use strict';
  if (globalThis.__etSelectionLoaded) return;
  globalThis.__etSelectionLoaded = true;

  const EASE = 'cubic-bezier(0.25, 0.46, 0.45, 0.94)';
  const SIZE = 32;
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
        border-radius: 50%; border: 1px solid rgba(255, 255, 255, .75); cursor: pointer;
        background: rgba(242, 240, 239, .92); -webkit-backdrop-filter: blur(12px); backdrop-filter: blur(12px);
        box-shadow: 0 6px 18px rgba(0, 0, 0, .18), 0 1px 3px rgba(0, 0, 0, .08);
        display: grid; place-items: center;
        opacity: 0; transform: scale(.85); pointer-events: none;
        transition: opacity 150ms ease-in, transform 150ms ease-in;
      }
      .btn.show {
        opacity: 1; transform: none; pointer-events: auto;
        transition: opacity 200ms ${EASE}, transform 200ms ${EASE};
      }
      .btn:hover { transform: scale(1.08); }
      .btn img { width: 20px; height: 20px; pointer-events: none; }
    `;
    btn = document.createElement('button');
    btn.className = 'btn';
    btn.type = 'button';
    btn.title = 'Explain with English Tools';
    btn.setAttribute('aria-label', 'Explain the selected text with English Tools');
    const img = document.createElement('img');
    img.alt = '';
    img.src = chrome.runtime.getURL('icons/logo.svg');
    btn.append(img);
    root.append(style, btn);
    (document.body || document.documentElement).append(host);

    // Keep the page's selection alive while clicking the icon.
    btn.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); });
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const req = current;
      hide();
      if (!req || !alive()) return;
      const api = globalThis.__englishTools;
      if (api && typeof api.explain === 'function') api.explain(req);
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

  function check() {
    if (!alive()) { hide(); return; }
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
  window.addEventListener('scroll', hide, { passive: true, capture: true });
  window.addEventListener('resize', hide, { passive: true });
})();
