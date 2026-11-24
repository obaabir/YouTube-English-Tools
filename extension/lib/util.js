// Pure helpers (no chrome.* APIs) so they can be unit-tested in Node.

const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

/** Text going OUT to an API: strip HTML tags and control characters, collapse spaces, max 500 chars. */
export function cleanInput(text, max = 500) {
  return String(text == null ? '' : text)
    .replace(/<[^>]*>/g, ' ')
    .replace(CONTROL_CHARS, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

/** Text coming BACK from an API: same cleaning (it is also only ever shown via textContent). */
export function cleanOutput(text, max = 2000) {
  return cleanInput(text, max);
}

/** CSV/Excel formula-injection guard: cells starting with = + - @ (or tab/CR) get a leading '. */
export function csvSafe(value) {
  const s = value == null ? '' : String(value);
  return /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
}

/** Normalise text for cache keys: lowercase, single spaces, trim edge punctuation. */
export function normalizeKey(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
}

/**
 * Decide how to treat a selection.
 * 1–3 words → 'word' (single word or short phrase); 4+ words → 'sentence'.
 */
export function classifySelection(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (!t) return null;
  const words = t.split(' ').filter((w) => /[\p{L}\p{N}]/u.test(w));
  if (!words.length) return null;
  return words.length <= 3 ? 'word' : 'sentence';
}

/** Pull the first JSON object out of a model reply (tolerates ``` fences / chatter). */
export function extractJson(text) {
  const s = String(text || '');
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('No JSON object in reply');
  return JSON.parse(s.slice(start, end + 1));
}

const str = (v) => (v == null ? '' : cleanOutput(v));
const TYPES = ['phrasal verb', 'idiom', 'vocabulary'];

export function validateWord(obj, term) {
  const out = {
    term: str(obj.term) || term,
    partOfSpeech: str(obj.partOfSpeech),
    meaning: str(obj.meaning),
    example: str(obj.example),
    bangla: str(obj.bangla),
    exampleBangla: str(obj.exampleBangla)
  };
  if (!out.meaning) throw new Error('Reply is missing the meaning');
  return out;
}

export function validateSentence(obj) {
  const items = Array.isArray(obj.items) ? obj.items : [];
  const out = {
    meaning: str(obj.meaning),
    bangla: str(obj.bangla),
    items: items
      .map((it) => {
        const type = str(it.type).toLowerCase();
        return {
          term: str(it.term),
          type: TYPES.includes(type) ? type : 'vocabulary',
          explanation: str(it.explanation),
          example: str(it.example),
          bangla: str(it.bangla)
        };
      })
      .filter((it) => it.term)
  };
  if (!out.meaning) throw new Error('Reply is missing the meaning');
  return out;
}

/** RFC 4180 CSV with a UTF-8 BOM so Excel shows Bangla correctly. */
export function toCsv(rows, columns) {
  const esc = (v) => {
    const s = v == null ? '' : String(v);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [columns.map((c) => esc(c.label)).join(',')];
  for (const r of rows) lines.push(columns.map((c) => esc(csvSafe(r[c.key]))).join(','));
  return '﻿' + lines.join('\r\n') + '\r\n';
}

export function formatTime(sec) {
  const s = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  const mm = h ? String(m).padStart(2, '0') : String(m);
  return (h ? h + ':' : '') + mm + ':' + String(r).padStart(2, '0');
}

/** Short source name for a saved word: "YouTube", "Wikipedia", … or the bare hostname. */
const KNOWN_SOURCES = {
  'youtube.com': 'YouTube', 'wikipedia.org': 'Wikipedia', 'coursera.org': 'Coursera',
  'bbc.com': 'BBC', 'bbc.co.uk': 'BBC', 'nytimes.com': 'NYTimes', 'theguardian.com': 'The Guardian',
  'medium.com': 'Medium', 'reddit.com': 'Reddit', 'google.com': 'Google', 'netflix.com': 'Netflix',
  'udemy.com': 'Udemy', 'khanacademy.org': 'Khan Academy', 'x.com': 'X', 'twitter.com': 'X'
};
export function sourceLabel(url) {
  try {
    const host = new URL(url).hostname.replace(/^www\./, '');
    for (const [domain, label] of Object.entries(KNOWN_SOURCES)) {
      if (host === domain || host.endsWith('.' + domain)) return label;
    }
    return host;
  } catch {
    return '';
  }
}
