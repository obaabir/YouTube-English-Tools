// Pure helpers (no chrome.* APIs) so they can be unit-tested in Node.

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

const str = (v) => (typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim());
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
  for (const r of rows) lines.push(columns.map((c) => esc(r[c.key])).join(','));
  return '﻿' + lines.join('\r\n') + '\r\n';
}

export function formatTime(sec) {
  const s = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  const mm = h ? String(m).padStart(2, '0') : String(m);
  return (h ? h + ':' : '') + mm + ':' + String(r).padStart(2, '0');
}
