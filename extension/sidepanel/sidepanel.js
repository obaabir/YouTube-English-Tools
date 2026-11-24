import { lookupWord, lookupSentence, translateExample, audioTranscribe } from '../lib/lookup-client.js';
import { getVocab, addVocab, removeVocab, isSaved, cacheGet, cacheSet } from '../lib/storage.js';
import { classifySelection, toCsv, formatTime, sourceLabel } from '../lib/util.js';

const { cueIndexAt } = globalThis.YTETCaptions;
const $ = (id) => document.getElementById(id);

/** Append children, skipping empty (null/false) ones. */
const add = (parent, ...kids) => parent.append(...kids.flat().filter(Boolean));

/** Tiny DOM builder. Text is always set via textContent (AI output is never parsed as HTML). */
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

// ======================================================================
// Connection to the YouTube tab
// ======================================================================
const conn = { tabId: null, port: null, gotMessage: false, retries: 0 };
let windowId = null;
let video = { status: 'idle', videoId: null, cues: [], track: null, title: '' };
let activeIdx = -1;
let lastTime = null, lastPaused = false; // last playback position from the tab (kept while paused)
let lineEls = [];

const isWatchUrl = (url) => /^https:\/\/www\.youtube\.com\/watch\?/.test(url || '');

// Overlay mode: this page is an iframe inside the YouTube tab itself.
const OVERLAY = document.documentElement.classList.contains('overlay');
// 'web' = opened on a non-YouTube page (or YouTube outside a video): no transcript, Prompt first.
const SITE = document.documentElement.dataset.site === 'web' ? 'web' : 'yt';
let pageInfo = { url: '', title: '' }; // the page the panel is shown on (sent by the host page)

async function attach() {
  if (OVERLAY && SITE === 'web') { // nothing to connect to: transcript is a YouTube-only feature
    renderVideo({ status: 'web_only' });
    return;
  }
  if (OVERLAY) {
    const tab = (await chrome.tabs.getCurrent()) ||
      (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
    disconnect();
    conn.tabId = tab ? tab.id : null;
    if (conn.tabId == null) renderVideo({ status: 'error', message: 'Could not find this tab. Reload the page.' });
    else connect();
    return;
  }
  const [tab] = await chrome.tabs.query({ active: true, windowId });
  disconnect();
  if (!tab || !isWatchUrl(tab.url)) {
    conn.tabId = tab ? tab.id : null;
    renderVideo({ status: 'not_watch' });
    return;
  }
  conn.tabId = tab.id;
  connect();
}

function connect() {
  conn.gotMessage = false;
  audioState.mode = null; // a (re)connected tab starts with audio off; it is re-requested below
  let port;
  try {
    port = chrome.tabs.connect(conn.tabId, { name: 'ytet-panel' });
  } catch {
    renderVideo({ status: 'no_script' });
    return;
  }
  conn.port = port;
  port.onMessage.addListener(onTabMessage);
  port.onDisconnect.addListener(() => {
    void chrome.runtime.lastError; // read it so Chrome doesn't log it as unchecked
    if (conn.port !== port) return;
    conn.port = null;
    if (!conn.gotMessage && conn.retries >= 2) {
      renderVideo({ status: 'no_script' }); // content script not in this tab
      return;
    }
    // Tab reloaded/navigated, or script not ready yet: retry shortly.
    conn.retries++;
    setTimeout(() => { if (!conn.port) attach(); }, 800);
  });
}

function disconnect() {
  if (conn.port) { const p = conn.port; conn.port = null; try { p.disconnect(); } catch {} }
}

function send(msg) { if (conn.port) conn.port.postMessage(msg); }

function onTabMessage(msg) {
  conn.gotMessage = true;
  conn.retries = 0;
  if (msg.type === 'state') renderVideo(msg.state);
  else if (msg.type === 'time') {
    lastTime = msg.t;
    lastPaused = !!msg.paused;
    setActiveByTime(msg.t, lastPaused);
  }
  else if (msg.type === 'audioChunk') handleAudioChunk(msg);
  else if (msg.type === 'audioError') { audioState.error = msg.message; updateAudioMode(); }
}

// ======================================================================
// Transcript rendering + sync
// ======================================================================
const STATUS_TEXT = {
  idle: ['', ''],
  ready: ['', ''],
  loading: ['', 'Loading captions…'],
  not_watch: ['warn', 'Open a YouTube video (youtube.com/watch…) to see its transcript.'],
  no_script: ['warn', 'This tab needs one reload after the extension was installed or updated.'],
  no_captions: ['warn', 'No captions available for this video.'],
  web_only: ['warn', 'Transcript is available on YouTube only. Use P (Prompt) to explain any text on this page.']
};

function renderVideo(state) {
  if (state.videoId !== video.videoId) { lastTime = null; clearSession(); } // never reuse another video's position or results
  const sameCues = state.status === 'ready' && video.status === 'ready' &&
    state.videoId === video.videoId && state.cues && state.cues.length === video.cues.length;
  video = { cues: [], ...state };

  // meta line
  const meta = $('meta');
  meta.textContent = '';
  if (state.title) meta.append(state.title);
  if (state.track) meta.append(` · ${state.track.name}`);
  meta.title = meta.textContent;

  // status box
  const box = $('statusBox');
  box.textContent = '';
  let [kind, text] = STATUS_TEXT[state.status] || ['err', state.message || 'Something went wrong.'];
  if (state.status === 'needs_cc') kind = 'warn';
  if (FILL_STATUSES.includes(state.status) && audioPref) {
    const lead = state.status === 'no_captions' ? 'No captions for this video. ' : (state.message || '') + ' Or: ';
    text = lead + (audioState.listening
      ? 'Building subtitles from the audio while the video plays (new lines about every 20 s).'
      : 'Click the 🎧 icon at the top to build English subtitles from the audio.');
  }
  if (text) {
    box.className = `notice ${kind}`;
    box.append(text);
    const actions = h('div', { class: 'actions' });
    if (state.status === 'no_script') {
      actions.append(h('button', { onclick: () => chrome.tabs.reload(conn.tabId) }, 'Reload tab'));
    } else if (state.status === 'needs_cc') {
      actions.append(
        h('button', { class: 'primary', onclick: () => send({ type: 'enableCC' }) }, 'Turn on CC'), ' ',
        h('button', { onclick: () => send({ type: 'reload' }) }, 'Try again'));
    } else if (state.status === 'error') {
      actions.append(h('button', { onclick: () => send({ type: 'reload' }) }, 'Try again'));
    }
    if (actions.childNodes.length) box.append(actions);
    box.hidden = false;
  } else {
    box.hidden = true;
  }

  if (!sameCues) renderLines(state.status === 'ready' ? state.cues : []);
  audioOnState(state);
}

// ======================================================================
// Audio backup — used ONLY when needed:
//   • fill: the video has no captions (or they could not be loaded) → transcript from the audio
//   • fix:  YouTube's captions censored words ("[ __ ]") → only those lines are re-heard
// Audio clips come from the content script; Gemini (in the background) transcribes them.
// ======================================================================
const FILL_STATUSES = ['no_captions', 'needs_cc'];
let audioPref = true; // Settings → "Audio backup"
const audioState = { videoId: null, mode: null, listening: false, fill: [], fixes: {}, busy: 0, error: '', note: '' };
const hasCensor = (t) => /\[\s*_+\s*\]/.test(t || '');
const audioKey = (vid) => `audio:${vid}`;
let pendingFillRender = false;

async function loadAudioPref() {
  try {
    const { prefs } = await chrome.storage.local.get('prefs');
    audioPref = !(prefs && prefs.audioBackup === false);
  } catch {}
}

async function audioOnState(state) {
  if (state.videoId !== audioState.videoId) { // new video: restore earlier audio results
    Object.assign(audioState, { videoId: state.videoId, listening: false, fill: [], fixes: {}, error: '', note: '' });
    if (state.videoId) {
      try {
        const saved = await cacheGet(audioKey(state.videoId));
        if (saved && audioState.videoId === state.videoId) {
          audioState.fill = Array.isArray(saved.value.fill) ? saved.value.fill : [];
          audioState.fixes = saved.value.fixes || {};
        }
      } catch {}
    }
  }
  if (video.videoId !== state.videoId) return;
  if (video.status === 'ready') applySavedFixes();
  if (FILL_STATUSES.includes(video.status) && audioPref && audioState.fill.length) showFillTranscript();
  updateAudioMode();
}

function applySavedFixes() {
  video.cues.forEach((cue, i) => {
    const fix = audioState.fixes[Math.round(cue.start * 1000)];
    if (fix && !cue.audioFixed) {
      cue.caption = cue.text;
      cue.text = fix;
      cue.audioFixed = true;
      updateLineText(i);
    }
  });
}

function updateLineText(i) {
  const cue = video.cues[i];
  const el = lineEls[i];
  if (!cue || !el) return;
  const txt = el.querySelector('.txt');
  txt.textContent = '';
  txt.append(...withCensorMarks(cue.text));
  el.classList.toggle('audio-fixed', !!cue.audioFixed);
  el.title = cue.audioFixed ? `Exact words from the audio (Gemini).\nYouTube caption said: ${cue.caption}` : '';
}

function showFillTranscript() {
  if (hoverLines) { pendingFillRender = true; return; } // don't move lines under the mouse
  pendingFillRender = false;
  video.cues = audioState.fill;
  renderLines(video.cues);
  lineEls.forEach((el) => { el.classList.add('audio-line'); el.title = 'Transcribed from the audio (Gemini)'; });
}
$('lines').addEventListener('mouseleave', () => { if (pendingFillRender) showFillTranscript(); });

function updateAudioMode() {
  let mode = null;
  if (audioPref && audioState.listening && video.videoId && !audioState.error) {
    if (FILL_STATUSES.includes(video.status)) mode = 'fill';
    else if (video.status === 'ready' &&
      video.cues.some((c) => hasCensor(c.text) && !c.audioFixed && (c.audioTries || 0) < 2)) mode = 'fix';
  }
  if (mode !== audioState.mode) {
    audioState.mode = mode;
    send({ type: 'audio', on: !!mode });
  }
  renderAudioChip();
}

function renderAudioChip() {
  const chip = $('audioChip');
  let text = '';
  if (audioState.error) text = `🎧 ${audioState.error}`;
  else if (audioState.mode === 'fill') text = audioState.busy ? '🎧 Transcribing the audio…' : '🎧 Listening… (plays → new lines every ~20 s)';
  else if (audioState.mode === 'fix') text = audioState.busy ? '🎧 Recovering censored words from the audio…' : '🎧 Censored words will be filled in from the audio as the video plays';
  if (audioState.note && !audioState.error) text += ` · ${audioState.note}`;
  // The 🎧 icon lives in the panel header (around this iframe): send it the state + tooltip.
  chip.hidden = true;
  let title = text.replace(/^🎧\s*/, '');
  if (!audioState.listening) {
    title = audioPref ? 'Audio listening: off – click to build subtitles from the video\'s audio'
      : 'Audio listening is turned off in Settings (Audio backup)';
  } else if (!title) {
    title = 'Audio listening: on – nothing to do here (this video already has complete captions)';
  }
  if (OVERLAY) window.parent.postMessage({ source: 'ytet-panel', type: 'audio', on: audioState.listening, title }, '*');
}

function toggleListening() {
  if (!audioPref) { audioState.listening = false; renderAudioChip(); return; } // switched off in Settings
  audioState.listening = !audioState.listening;
  audioState.error = '';
  audioState.note = '';
  if (audioState.listening) video.cues.forEach((c) => { c.audioTries = 0; }); // give censored lines a fresh try
  renderVideo({ ...video }); // refresh the "no captions" message
  updateAudioMode();
}

function saveAudio() {
  if (!audioState.videoId) return;
  cacheSet(audioKey(audioState.videoId), { fill: audioState.fill.slice(-2000), fixes: audioState.fixes }).catch(() => {});
}

function onAudioError(err) {
  if (err.code === 'NEEDS_GEMINI' || err.code === 'AUTH' || err.code === 'PERMISSION') {
    audioState.error = err.message;        // permanent until settings change
    audioState.note = '';
  } else {
    audioState.note = err.message;         // temporary (busy, limit, network): keep listening
  }
}

function handleAudioChunk(c) {
  if (!audioState.mode || !c || c.videoId !== video.videoId || !(c.t1 > c.t0) || !(c.secs > 0)) return;
  const scale = c.secs / (c.t1 - c.t0); // video seconds → audio seconds (playback speed)
  const done = () => { audioState.busy--; updateAudioMode(); };
  if (audioState.mode === 'fix') {
    const targets = [];
    video.cues.forEach((cue, i) => {
      if (cue.audioFixed || !hasCensor(cue.text) || (cue.audioTries || 0) >= 2) return;
      const overlap = Math.min(cue.end, c.t1) - Math.max(cue.start, c.t0);
      if (overlap > 0 && overlap >= 0.5 * Math.max(0.5, cue.end - cue.start)) targets.push(i);
    });
    if (!targets.length) return;
    targets.forEach((i) => { video.cues[i].audioTries = (video.cues[i].audioTries || 0) + 1; });
    audioState.busy++;
    renderAudioChip();
    const cuesRef = video.cues;
    audioTranscribe({
      mode: 'fix', data: c.data, mime: c.mime, secs: c.secs,
      lines: targets.map((i) => ({ id: i, start: Math.max(0, (cuesRef[i].start - c.t0) * scale), text: cuesRef[i].text }))
    }).then((res) => {
      audioState.note = '';
      if (cuesRef !== video.cues) return; // video changed meanwhile
      for (const { id, text } of res.lines || []) {
        const cue = video.cues[id];
        if (!cue || cue.audioFixed || !text || text === cue.text) continue;
        cue.caption = cue.text;
        cue.text = text;
        cue.audioFixed = true;
        updateLineText(id);
        audioState.fixes[Math.round(cue.start * 1000)] = text;
      }
      saveAudio();
    }).catch(onAudioError).finally(done);
  } else {
    audioState.busy++;
    renderAudioChip();
    const vid = c.videoId;
    audioTranscribe({ mode: 'fill', data: c.data, mime: c.mime, secs: c.secs }).then((res) => {
      audioState.note = '';
      if (vid !== audioState.videoId) return;
      const segs = (res.segments || []).map((s) => ({ start: c.t0 + s.start / scale, text: s.text, audio: true }));
      const keep = audioState.fill.filter((x) => x.start < c.t0 - 0.2 || x.start >= c.t1); // replace this window
      const all = [...keep, ...segs].sort((a, b) => a.start - b.start);
      all.forEach((x, k) => { x.end = all[k + 1] ? Math.min(all[k + 1].start, x.start + 8) : x.start + 4; });
      audioState.fill = all;
      saveAudio();
      if (FILL_STATUSES.includes(video.status)) showFillTranscript();
    }).catch(onAudioError).finally(done);
  }
}

/**
 * YouTube's auto-generated captions replace swear words with "[ __ ]" before they reach us.
 * Keep that text exactly as it is (nothing is guessed or invented), but mark it clearly.
 */
const CENSOR_MARK = /\[\s*_+\s*\]/g;
function withCensorMarks(text) {
  const parts = [];
  let last = 0;
  for (const m of text.matchAll(CENSOR_MARK)) {
    if (m.index > last) parts.push(text.slice(last, m.index));
    parts.push(h('span', { class: 'censored', title: 'This word was censored by YouTube\'s captions (not by this extension). The original word is not available.' }, m[0]));
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

function renderLines(cues) {
  const wrap = $('lines');
  wrap.textContent = '';
  activeIdx = -1;
  $('now').textContent = '';
  const frag = document.createDocumentFragment();
  lineEls = cues.map((c, i) => {
    const el = h('div', { class: 'line', 'data-i': i },
      h('button', { class: 'ts', 'data-ts': formatTime(c.start), title: 'Play from here', 'aria-label': `Seek to ${formatTime(c.start)}` }),
      h('span', { class: 'txt' }, withCensorMarks(c.text)),
      h('button', { class: 'pick', type: 'button', title: 'Add this line to the selection', 'aria-label': 'Add line to selection' }));
    frag.append(el);
    return el;
  });
  wrap.append(frag);
  clearPicks(); // new video → old line selection no longer applies
  // Re-apply the current position right away (a paused video sends no new time updates).
  if (lastTime != null && cues.length) setActiveByTime(lastTime, lastPaused);
}

let hoverLines = false;
let hoverNow = false;
$('lines').addEventListener('mouseenter', () => (hoverLines = true));
$('lines').addEventListener('mouseleave', () => (hoverLines = false));
$('now').addEventListener('mouseenter', () => (hoverNow = true));
$('now').addEventListener('mouseleave', () => (hoverNow = false));

function setActiveByTime(t, paused = false) {
  if (!video.cues.length) return;
  let idx = cueIndexAt(video.cues, t);
  // Paused between two lines: keep the line at/before the playback position highlighted.
  if (idx < 0 && paused) {
    for (let k = video.cues.length - 1; k >= 0; k--) {
      if (video.cues[k].start <= t) { idx = k; break; }
    }
  }
  const now = $('now');
  if (idx === activeIdx) return;
  if (activeIdx >= 0 && lineEls[activeIdx]) lineEls[activeIdx].classList.remove('active');
  activeIdx = idx;
  if (idx < 0) { if (!hoverNow) now.classList.add('dim'); return; }
  const el = lineEls[idx];
  el.classList.add('active');
  // Don't move text while the user is reading/selecting it.
  if (!hoverNow) {
    now.textContent = video.cues[idx].text;
    now.dataset.i = idx;
    now.classList.remove('dim');
  }
  if (!hoverLines) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
}

// Click a line → seek (but not when the user is selecting text or double-clicking a word).
let clickTimer = null;
$('lines').addEventListener('click', (e) => {
  const line = e.target.closest('.line');
  if (!line) { clearPicks(); return; } // empty area of the transcript
  const i = Number(line.dataset.i);
  if (e.target.closest('.pick')) { togglePick(i); return; } // "+" toggles this line
  if (e.shiftKey) { pickRange(i); return; }                  // Shift+click: range from the anchor line
  if (e.target.closest('.ts')) { seek(i); pickOnly(i); return; }
  if (e.detail > 1) { clearTimeout(clickTimer); return; }
  clearTimeout(clickTimer);
  clickTimer = setTimeout(() => {
    if (window.getSelection().isCollapsed) { seek(i); pickOnly(i); }
  }, 260);
});
$('lines').addEventListener('dblclick', () => clearTimeout(clickTimer));
// Shift+click must not extend the browser's text selection across lines.
$('lines').addEventListener('mousedown', (e) => {
  if (e.shiftKey && e.target.closest('.line')) e.preventDefault();
});

// ======================================================================
// Multi-line selection → "Explain (n lines)" → one sentence lookup
// ======================================================================
const MAX_PICK = 5;
const picked = new Set(); // cue indexes
let pickAnchor = -1;
let toastTimer = null;

function renderPicks() {
  lineEls.forEach((el, i) => el.classList.toggle('picked', picked.has(i)));
  const btn = $('explainBtn');
  const n = picked.size;
  btn.textContent = `Explain (${n} line${n === 1 ? '' : 's'})`;
  btn.classList.toggle('show', n > 0);
  btn.tabIndex = n > 0 ? 0 : -1;
}
function showPickToast(text) {
  const t = $('pickToast');
  t.textContent = text;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 1600);
}
function clearPicks() {
  if (!picked.size && pickAnchor < 0) return;
  picked.clear();
  pickAnchor = -1;
  renderPicks();
}
function pickOnly(i) {
  picked.clear();
  picked.add(i);
  pickAnchor = i;
  renderPicks();
}
function togglePick(i) {
  if (picked.has(i)) picked.delete(i);
  else if (picked.size >= MAX_PICK) { showPickToast(`Max ${MAX_PICK} lines`); return; }
  else { picked.add(i); pickAnchor = i; }
  renderPicks();
}
function pickRange(i) {
  if (pickAnchor < 0) { pickOnly(i); return; }
  const step = i >= pickAnchor ? 1 : -1;
  let end = i;
  if (Math.abs(i - pickAnchor) + 1 > MAX_PICK) {
    end = pickAnchor + step * (MAX_PICK - 1);
    showPickToast(`Max ${MAX_PICK} lines`);
  }
  picked.clear();
  for (let k = pickAnchor; k !== end + step; k += step) picked.add(k);
  renderPicks();
}

$('explainBtn').addEventListener('click', () => {
  if (!picked.size) return;
  const idx = [...picked].sort((a, b) => a - b); // chronological, even if not adjacent
  const text = idx.map((k) => video.cues[k] && video.cues[k].text).filter(Boolean)
    .join(' ').replace(/\s+/g, ' ').trim();
  if (!text) return;
  // Same path as a normal text selection; combined lines are always "Sentence" mode.
  runLookup({ text: text.slice(0, 500), mode: 'sentence', cueIndex: idx[0] });
});

// Clicking an empty area of the panel clears the line selection.
document.addEventListener('click', (e) => {
  if (!picked.size) return;
  if (e.target.closest('.line, #explainBtn, #selbar, #result, .lines')) return;
  clearPicks();
});

function seek(i) {
  const cue = video.cues[i];
  if (!cue) return;
  send({ type: 'seek', t: cue.start + 0.01 });
}

// ======================================================================
// Selection → lookup
// ======================================================================
let selection = null; // { text, mode, cueIndex }

function cueIndexFromNode(node) {
  const el = node && (node.nodeType === 1 ? node : node.parentElement);
  if (!el) return -1;
  const line = el.closest('.line');
  if (line) return Number(line.dataset.i);
  if (el.closest('#now')) return Number($('now').dataset.i ?? -1);
  return -1;
}

function onSelectionDone() {
  const sel = window.getSelection();
  const text = sel.toString().replace(/\s+/g, ' ').trim();
  const inArea = sel.anchorNode && ($('lines').contains(sel.anchorNode) || $('now').contains(sel.anchorNode));
  if (!text || !inArea) return;
  const mode = classifySelection(text);
  if (!mode) return;
  // Same text whose result is already open (e.g. mouseup after clicking Look up): don't show it twice.
  if ($('transcriptView').classList.contains('split') && text.slice(0, 500) === shownText) return;
  selection = { text: text.slice(0, 500), mode, cueIndex: cueIndexFromNode(sel.anchorNode) };
  $('selMode').textContent = mode === 'word' ? 'Word' : 'Sentence';
  $('selText').textContent = `“${selection.text}”`;
  $('selText').title = selection.text;
  $('selbar').hidden = false;
  // Speed: start the lookup in the background right away; "Look up" then reuses it.
  clearTimeout(prefetchTimer);
  const s = selection;
  prefetchTimer = setTimeout(() => startLookup(s), 250);
}
let prefetchTimer = null;

// Lookups shared between the background prefetch and the Look up button (no double requests).
const inflight = new Map();
function startLookup(sel) {
  const ctx = sel.mode === 'word' ? (sel.context != null ? sel.context : contextFor(sel.cueIndex)) : '';
  const key = `${sel.mode}|${sel.text}|${ctx}`;
  let entry = inflight.get(key);
  if (entry) return entry;
  entry = { bangla: null, onBangla: null };
  const onBangla = (bn) => { entry.bangla = bn; if (entry.onBangla) entry.onBangla(bn); };
  entry.promise = sel.mode === 'word' ? lookupWord(sel.text, ctx) : lookupSentence(sel.text, onBangla);
  inflight.set(key, entry);
  entry.promise.then(() => {}, () => {}).then(() => inflight.delete(key)); // finished → later calls hit the cache
  return entry;
}
document.addEventListener('mouseup', () => setTimeout(onSelectionDone, 0));
document.addEventListener('keyup', (e) => { if (e.shiftKey) onSelectionDone(); });

$('lookupBtn').addEventListener('click', () => selection && runLookup(selection));
// 50/50 split: transcript on top, lookup result slides up from below (animated in CSS).
const openResult = () => {
  $('transcriptView').classList.add('split');
  $('selbar').hidden = true; // the selected text is shown once, in bold, at the top of the result
};
const closeResult = () => { $('transcriptView').classList.remove('split'); clearPicks(); };
$('closeResult').addEventListener('click', closeResult);
// After the split animation, keep the playing line centred in the (now smaller/larger) transcript.
$('result').addEventListener('transitionend', (e) => {
  if (e.propertyName === 'flex-grow' && activeIdx >= 0 && lineEls[activeIdx] && !hoverLines) {
    lineEls[activeIdx].scrollIntoView({ block: 'center', behavior: 'smooth' });
  }
});

let lookupToken = 0;
let shownText = '';
async function runLookup(sel) {
  const token = ++lookupToken;
  shownText = sel.text;
  const body = $('resultBody');
  openResult();
  body.textContent = '';
  const status = h('div', { class: 'muted small' }, 'Looking up…');
  add(body, h('div', { class: 'headline' }, sel.text), status);
  // Live timer so a slow answer never looks frozen.
  const started = Date.now();
  let label = 'Looking up…';
  const tick = setInterval(() => {
    if (token !== lookupToken) return clearInterval(tick);
    status.textContent = `${label} ${((Date.now() - started) / 1000).toFixed(1)}s`;
  }, 200);
  const entry = startLookup(sel);
  // Sentence: show the quick Bangla translation as soon as it arrives, while the AI finishes.
  entry.onBangla = (bn) => {
    if (token !== lookupToken || !bn) return;
    body.textContent = '';
    add(body, h('div', { class: 'headline' }, sel.text), row('বাংলা', bn, 'bn'),
      h('h4', {}, 'Phrasal verbs, idioms & vocabulary'), status);
    label = 'Finding idioms & phrasal verbs…';
  };
  if (entry.bangla) entry.onBangla(entry.bangla);
  try {
    const { data, cached } = await entry.promise;
    clearInterval(tick);
    if (token !== lookupToken) return;
    body.textContent = '';
    if (sel.mode === 'word') await renderWord(body, data, sel);
    else await renderSentence(body, data, sel);
    if (cached) add(body, h('div', { class: 'muted small' }, 'From cache'));
    // Dictionary results: fill in the Bangla of the example afterwards (result is already visible).
    if (sel.mode === 'word' && data.example && !data.exampleBangla) {
      translateExample(sel.text, data).then((bn) => {
        if (token !== lookupToken || !bn) return;
        const slot = body.querySelector('[data-exbn]');
        if (slot) { slot.querySelector('.value').textContent = bn; slot.classList.remove('pending'); }
      }).catch(() => {
        const slot = body.querySelector('[data-exbn]');
        if (slot) slot.remove();
      });
    }
  } catch (err) {
    clearInterval(tick);
    if (token !== lookupToken) return;
    body.textContent = '';
    const actions = h('div', { class: 'actions' });
    if (err.code === 'NO_KEY' || err.code === 'AUTH' || err.code === 'PERMISSION') {
      actions.append(h('button', { onclick: () => chrome.runtime.openOptionsPage() }, 'Open Settings'));
    } else {
      actions.append(h('button', { onclick: () => runLookup(sel) }, 'Retry'));
    }
    add(body, h('div', { class: 'headline' }, sel.text),
      h('div', { class: 'notice err' }, err.message || String(err), actions));
  }
}

function field(label, value, cls) {
  if (!value) return null;
  return h('div', { class: 'field' }, h('b', {}, label + ': '), h('span', { class: cls }, value));
}

/** Stacked label + value row used in the lookup result. */
function row(label, value, cls = '') {
  if (!value) return null;
  return h('div', { class: 'row' }, h('span', { class: 'label' }, label), h('div', { class: `value ${cls}` }, value));
}

/** Caption text around a line (previous + current + next) so a word is explained in context. */
function contextFor(i) {
  if (!Number.isInteger(i) || i < 0 || !video.cues[i]) return '';
  return [i - 1, i, i + 1]
    .map((k) => video.cues[k] && video.cues[k].text)
    .filter(Boolean).join(' ').replace(/\s+/g, ' ').trim().slice(0, 400);
}

function sourceInfo(sel) {
  if (sel.src) return sel.src; // Prompt tab / page selection: source set by the caller
  const cue = video.cues[sel.cueIndex];
  const time = cue ? Math.floor(cue.start) : 0;
  return {
    source: cue ? cue.text : sel.text,
    videoId: video.videoId || '',
    videoTitle: video.title || '',
    time,
    url: video.videoId ? `https://www.youtube.com/watch?v=${video.videoId}&t=${time}s` : '',
    sourceLabel: 'YouTube'
  };
}

async function saveButton(item) {
  const btn = h('button', { class: 'save small' }, 'Save');
  const mark = () => { btn.textContent = 'Saved ✓'; btn.disabled = true; btn.classList.add('saved'); };
  if (await isSaved(item)) mark();
  btn.addEventListener('click', async () => { await addVocab(item); mark(); });
  return btn;
}

async function renderWord(body, d, sel) {
  const item = { term: d.term, type: 'word', meaning: d.meaning, example: d.example, bangla: d.bangla, ...sourceInfo(sel) };
  add(body, 
    // 1. word (bold)  2. meaning  3. example  4. Bangla of the word  5. Bangla of the example
    h('h3', {}, d.term, d.partOfSpeech ? h('span', { class: 'badge' }, d.partOfSpeech) : null,
      h('span', { class: 'spacer' }), await saveButton(item)),
    row(d.contextual ? 'Meaning (in this sentence)' : 'Meaning', d.meaning),
    row('Example', d.example, 'ex'),
    row('বাংলা', d.bangla, 'bn'),
    d.exampleBangla
      ? row('উদাহরণ (বাংলা)', d.exampleBangla, 'bn')
      : d.example
        ? h('div', { class: 'row pending', 'data-exbn': '' }, h('span', { class: 'label' }, 'উদাহরণ (বাংলা)'), h('div', { class: 'value bn muted' }, '…'))
        : null,
    d.banglaError ? h('div', { class: 'muted small' }, d.banglaError) : null,
    d.note ? h('div', { class: 'muted small' }, d.note) : null,
    d.contextNote ? h('div', { class: 'muted small' }, d.contextNote) : null
  );
}

function needsKeyNotice() {
  return h('div', { class: 'notice warn' },
    'Add a free Gemini key in Settings to enable idiom extraction. ',
    h('button', { class: 'link', onclick: () => chrome.runtime.openOptionsPage() }, 'Open Settings'));
}

const badgeClass = (type) => 'badge' + (type === 'idiom' ? ' idiom' : type === 'phrasal verb' ? ' phrasal' : '');

async function renderSentence(body, d, sel) {
  // 1. sentence (bold)  2. Bangla  3. (with a key) simple meaning + idioms / phrasal verbs
  add(body,
    h('div', { class: 'headline' }, sel.text),
    row('বাংলা', d.bangla, 'bn'),
    d.meaning ? h('div', { class: 'plain' }, d.meaning) : null, // no section label
    h('h4', {}, 'Phrasal verbs, idioms & vocabulary')
  );
  if (d.needsKey) {
    add(body, needsKeyNotice());
    return;
  }
  if (d.aiError) { // AI was busy: Bangla above still shown
    add(body, h('div', { class: 'notice warn' },
      `Idioms & phrasal verbs are not available right now. ${d.aiError}`,
      h('div', { class: 'actions' }, h('button', { onclick: () => (sel.onRetry ? sel.onRetry() : runLookup(sel)) }, 'Retry'))));
    return;
  }
  if (!d.items.length) {
    add(body, h('div', { class: 'muted' }, 'None found in this sentence.'));
    return;
  }
  const src = sourceInfo(sel);
  for (const it of d.items) {
    const item = { term: it.term, type: it.type, meaning: it.explanation, example: it.example, bangla: it.bangla, ...src, source: sel.text };
    add(body, h('div', { class: 'item' },
      h('div', { class: 'head' },
        h('span', { class: badgeClass(it.type) }, it.type),
        h('span', { class: 'term' }, it.term),
        h('span', { class: 'spacer' }),
        await saveButton(item)),
      it.explanation ? h('div', {}, it.explanation) : null,
      field('Example', it.example),
      field('বাংলা', it.bangla, 'bn')));
  }
}

// ======================================================================
// Vocabulary view
// ======================================================================
async function renderVocab() {
  const all = await getVocab();
  $('vocabCount').textContent = all.length ? `(${all.length})` : '';
  if ($('vocabView').hidden) return;
  const q = $('vocabSearch').value.trim().toLowerCase();
  const list = q
    ? all.filter((v) => [v.term, v.meaning, v.bangla, v.example, v.type].some((s) => (s || '').toLowerCase().includes(q)))
    : all;
  const wrap = $('vocabList');
  wrap.textContent = '';
  if (!list.length) {
    wrap.append(h('div', { class: 'empty muted' },
      all.length ? 'No matches.' : 'No saved words yet. Select a word or sentence in the transcript, look it up, and press Save.'));
    return;
  }
  for (const v of list) {
    const link = v.videoId ? `https://www.youtube.com/watch?v=${encodeURIComponent(v.videoId)}&t=${v.time || 0}s` : safeHttpUrl(v.url);
    const label = v.sourceLabel || (v.videoId ? 'YouTube' : sourceLabel(v.url || ''));
    const linkText = v.videoId ? `From: ${v.videoTitle || 'video'} @ ${formatTime(v.time)}` : `From: ${v.pageTitle || label || 'page'}`;
    wrap.append(h('div', { class: 'vitem' },
      h('div', { class: 'head' },
        h('span', { class: 'term' }, v.term),
        h('span', { class: badgeClass(v.type) }, v.type),
        h('button', { class: 'icon del', title: 'Delete', 'aria-label': `Delete ${v.term}`, onclick: () => removeVocab(v.id) }, '🗑')),
      label ? h('div', { class: 'src-tag' }, label) : null,
      v.meaning ? h('div', {}, v.meaning) : null,
      field('Example', v.example),
      field('বাংলা', v.bangla, 'bn'),
      link ? h('div', { class: 'small' }, h('a', { href: link, target: '_blank', rel: 'noopener noreferrer' }, linkText)) : null));
  }
}

$('vocabSearch').addEventListener('input', renderVocab);

$('exportCsv').addEventListener('click', async () => {
  const all = await getVocab();
  if (!all.length) { alert('Your vocabulary list is empty.'); return; }
  const rows = all.map((v) => ({
    ...v,
    sourceLabel: v.sourceLabel || (v.videoId ? 'YouTube' : sourceLabel(v.url || '')),
    title: v.videoTitle || v.pageTitle || '',
    url: v.videoId ? `https://www.youtube.com/watch?v=${v.videoId}&t=${v.time || 0}s` : (v.url || '')
  }));
  const csv = toCsv(rows, [
    { key: 'term', label: 'Term' }, { key: 'type', label: 'Type' }, { key: 'meaning', label: 'Meaning' },
    { key: 'example', label: 'Example' }, { key: 'bangla', label: 'Bangla' }, { key: 'source', label: 'Source sentence' },
    { key: 'sourceLabel', label: 'Source' }, { key: 'title', label: 'Video / page' }, { key: 'url', label: 'Link' },
    { key: 'addedAt', label: 'Added' }
  ]);
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const a = h('a', { href: url, download: `english-vocab-${new Date().toISOString().slice(0, 10)}.csv` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
});

// ======================================================================
// Tabs, settings, startup
// ======================================================================
function switchView(view) {
  if (!['transcript', 'vocab', 'prompt'].includes(view)) return;
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.view === view));
  clearPicks();
  $('transcriptView').hidden = view !== 'transcript';
  $('vocabView').hidden = view !== 'vocab';
  $('promptView').hidden = view !== 'prompt';
  renderVocab();
  if (view === 'prompt') setTimeout(() => $('promptInput').focus({ preventScroll: true }), 0);
}
document.querySelectorAll('.tab').forEach((tab) =>
  tab.addEventListener('click', () => switchView(tab.dataset.view)));

// Back (Vocabulary / Prompt) → main view: Transcript on YouTube, Prompt on other sites.
const HOME_VIEW = SITE === 'web' ? 'prompt' : 'transcript';
document.querySelectorAll('[data-back]').forEach((btn) => btn.addEventListener('click', () => {
  switchView(HOME_VIEW);
  // keep the T / V / P bar around the panel in step
  if (OVERLAY) window.parent.postMessage({ source: 'ytet-panel', type: 'view', view: HOME_VIEW }, '*');
}));

const openSettings = () => chrome.runtime.openOptionsPage();
$('openSettings').addEventListener('click', openSettings);

// Overlay mode: the compact header (T / V / ⚙) lives in the page around this iframe.
if (OVERLAY) {
  window.addEventListener('message', (e) => {
    if (e.source !== window.parent || !e.data || e.data.source !== 'ytet-host') return;
    const d = e.data;
    if (d.type === 'view') switchView(d.view);
    else if (d.type === 'settings') openSettings();
    else if (d.type === 'audioToggle') toggleListening();
    else if (d.type === 'page') {
      const url = str(d.url, 2000);
      if (pageInfo.url && url !== pageInfo.url && SITE === 'web') clearSession(); // new page → fresh panel
      pageInfo = { url, title: str(d.title, 300) };
    }
    else if (d.type === 'explain' && typeof d.text === 'string') {
      switchView('prompt');
      $('promptInput').value = d.text.slice(0, 500);
      explainInPrompt(d.text, { context: str(d.context, 600), url: str(d.url, 2000), title: str(d.title, 300) });
    }
  });
  // Tell the page around this iframe that we are ready for messages.
  window.parent.postMessage({ source: 'ytet-panel', type: 'ready' }, '*');
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.vocab) renderVocab();
  if (changes.prefs || changes.settings) { // audio backup switch or a new key
    audioState.error = '';
    loadAudioPref().then(updateAudioMode);
  }
});

chrome.tabs.onActivated.addListener((info) => { if (!OVERLAY && info.windowId === windowId) attach(); });
chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (OVERLAY) return; // the content script follows YouTube navigation itself
  if (tab.windowId !== windowId || !tab.active) return;
  // Full page loads, or moving between watch / non-watch pages.
  if (info.status === 'complete' && !conn.port) attach();
  else if (info.url && isWatchUrl(info.url) !== (video.status !== 'not_watch')) attach();
});

(async function init() {
  if (SITE === 'web') switchView('prompt');
  windowId = (await chrome.windows.getCurrent()).id;
  await loadAudioPref();
  renderVocab();
  attach();
})();

// ======================================================================
// Prompt tab (P): paste / type / selected text → explain. Chat-style history for this session.
// Uses exactly the same lookups as the transcript (startLookup → background).
// ======================================================================
function str(v, max) { return typeof v === 'string' ? v.slice(0, max) : ''; }
function safeHttpUrl(u) {
  try { const x = new URL(u); return x.protocol === 'https:' || x.protocol === 'http:' ? x.href : null; } catch { return null; }
}

async function explainInPrompt(raw, info = {}) {
  const text = String(raw || '').replace(/\s+/g, ' ').trim().slice(0, 500);
  const mode = classifySelection(text);
  if (!mode) return;
  const url = info.url || pageInfo.url;
  const sel = {
    text, mode, cueIndex: -1,
    context: mode === 'word' ? (info.context || '') : '',
    onRetry: () => { card.remove(); explainInPrompt(text, info); },
    src: {
      source: (info.context || text).slice(0, 300), url: safeHttpUrl(url) || '',
      sourceLabel: sourceLabel(url), pageTitle: info.title || pageInfo.title || '', videoId: '', videoTitle: '', time: 0
    }
  };
  $('chatEmpty').hidden = true;
  $('chat').querySelectorAll('.card').forEach((c) => c.remove()); // only the newest explanation is kept
  const body = h('div', { class: 'card-body' });
  const card = h('div', { class: 'card' }, body);
  $('chat').append(card);
  const status = h('div', { class: 'muted small' }, 'Looking up…');
  add(body, h('div', { class: 'headline' }, text), status);
  card.scrollIntoView({ behavior: 'smooth', block: 'end' });

  const started = Date.now();
  let label = 'Looking up…';
  const tick = setInterval(() => { status.textContent = `${label} ${((Date.now() - started) / 1000).toFixed(1)}s`; }, 200);
  const entry = startLookup(sel);
  entry.onBangla = (bn) => {
    if (!bn || !status.isConnected) return;
    body.textContent = '';
    add(body, h('div', { class: 'headline' }, text), row('বাংলা', bn, 'bn'), status);
    label = 'Finding idioms & phrasal verbs…';
  };
  if (entry.bangla) entry.onBangla(entry.bangla);
  try {
    const { data } = await entry.promise;
    clearInterval(tick);
    body.textContent = '';
    if (mode === 'word') await renderWord(body, data, sel);
    else {
      await renderSentence(body, data, sel);
      // Save the whole sentence too (with its Bangla and meaning).
      const item = { term: text, type: 'sentence', meaning: data.meaning || '', example: '', bangla: data.bangla || '', ...sel.src };
      body.querySelector('.headline').after(h('div', { class: 'card-actions' }, await saveButton(item)));
    }
    if (mode === 'word' && data.example && !data.exampleBangla) {
      translateExample(text, data).then((bn) => {
        const slot = body.querySelector('[data-exbn]');
        if (slot && bn) { slot.querySelector('.value').textContent = bn; slot.classList.remove('pending'); }
      }).catch(() => { const slot = body.querySelector('[data-exbn]'); if (slot) slot.remove(); });
    }
  } catch (err) {
    clearInterval(tick);
    body.textContent = '';
    const actions = h('div', { class: 'actions' });
    if (err.code === 'NO_KEY' || err.code === 'AUTH' || err.code === 'PERMISSION') {
      actions.append(h('button', { onclick: () => chrome.runtime.openOptionsPage() }, 'Open Settings'));
    } else {
      actions.append(h('button', { onclick: () => { card.remove(); explainInPrompt(text, info); } }, 'Retry'));
    }
    add(body, h('div', { class: 'headline' }, text), h('div', { class: 'notice err' }, err.message || String(err), actions));
  }
  card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

/** Forget earlier explanations: Prompt cards, the transcript result and the selection bar. */
function clearSession() {
  const chat = $('chat');
  if (chat) { chat.querySelectorAll('.card').forEach((c) => c.remove()); $('chatEmpty').hidden = false; }
  if ($('promptInput')) $('promptInput').value = '';
  lookupToken++;                       // ignore answers still on their way
  shownText = '';
  $('resultBody').textContent = '';
  $('selbar').hidden = true;
  $('transcriptView').classList.remove('split');
}

function submitPrompt() {
  const v = $('promptInput').value;
  if (!v.trim()) return;
  explainInPrompt(v, { url: pageInfo.url, title: pageInfo.title });
}
$('promptBtn').addEventListener('click', submitPrompt);
$('promptInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submitPrompt(); } // Shift+Enter = new line
});
