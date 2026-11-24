// Caption parsing helpers. Classic script (used by the content script) that also
// works under Node for unit tests.
(function (root) {
  'use strict';

  const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'" };
  function decodeEntities(s) {
    return s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => {
      if (e[0] === '#') {
        const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(code) ? String.fromCodePoint(code) : m;
      }
      return ENTITIES[e.toLowerCase()] ?? m;
    });
  }

  const clean = (s) => s.replace(/\s+/g, ' ').trim();

  // Make cue ends non-overlapping (auto-generated captions roll and overlap).
  function finalize(cues) {
    cues.sort((a, b) => a.start - b.start);
    for (let i = 0; i < cues.length; i++) {
      const next = cues[i + 1];
      if (next && cues[i].end > next.start) cues[i].end = next.start;
      if (cues[i].end <= cues[i].start) cues[i].end = cues[i].start + 0.5;
    }
    return cues;
  }

  /** YouTube "json3" format → [{start, end, text}] in seconds. */
  function parseJson3(data) {
    const events = (data && data.events) || [];
    const cues = [];
    for (const ev of events) {
      if (!ev.segs) continue;
      const text = clean(ev.segs.map((s) => s.utf8 || '').join(''));
      if (!text) continue;
      const start = (ev.tStartMs || 0) / 1000;
      cues.push({ start, end: start + (ev.dDurationMs || 0) / 1000, text });
    }
    return finalize(cues);
  }

  /** Legacy XML timedtext (<text start dur>) or srv3 (<p t d>) → cues. */
  function parseXml(xml) {
    const cues = [];
    const re = /<(text|p)\b([^>]*)>([\s\S]*?)<\/\1>/g;
    let m;
    while ((m = re.exec(xml))) {
      const attrs = m[2];
      const num = (name) => {
        const a = new RegExp(`\\b${name}="([\\d.]+)"`).exec(attrs);
        return a ? parseFloat(a[1]) : NaN;
      };
      let start, dur;
      if (m[1] === 'text') { start = num('start'); dur = num('dur'); }
      else { start = num('t') / 1000; dur = num('d') / 1000; }
      if (!Number.isFinite(start)) continue;
      const text = clean(decodeEntities(m[3].replace(/<[^>]+>/g, '')));
      if (!text) continue;
      cues.push({ start, end: start + (Number.isFinite(dur) ? dur : 2), text });
    }
    return finalize(cues);
  }

  /** Parse any caption response body. Returns [] for empty/unknown. */
  function parseCaptions(body) {
    const t = (body || '').trim();
    if (!t) return [];
    if (t[0] === '{') {
      try { return parseJson3(JSON.parse(t)); } catch { return []; }
    }
    if (t[0] === '<') return parseXml(t);
    return [];
  }

  /** Prefer English manual captions, then English auto, then anything. */
  function pickTrack(tracks) {
    const en = (t) => /^en\b/i.test(t.lang || '');
    const manual = (t) => t.kind !== 'asr';
    return (
      tracks.find((t) => en(t) && manual(t)) ||
      tracks.find(en) ||
      tracks.find(manual) ||
      tracks[0] ||
      null
    );
  }

  /** Index of the cue active at time t (binary search), or -1. */
  function cueIndexAt(cues, t) {
    let lo = 0, hi = cues.length - 1, ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (cues[mid].start <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
    }
    if (ans >= 0 && t >= cues[ans].end + 1.5) return -1; // in a gap
    return ans;
  }

  const api = { parseJson3, parseXml, parseCaptions, pickTrack, cueIndexAt, decodeEntities };
  root.YTETCaptions = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
