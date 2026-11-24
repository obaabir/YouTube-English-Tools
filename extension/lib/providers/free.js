// Free, key-less services:
//   • Free Dictionary API (dictionaryapi.dev) → English meaning + example
//   • MyMemory (mymemory.translated.net)      → Bangla translation (anonymous limit ~5000 chars/day)
import { LookupError } from './errors.js';
import { cleanOutput } from '../util.js';

async function getJson(url, timeoutMs = 15000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    let data = null;
    try { data = await res.json(); } catch {}
    return { status: res.status, data };
  } catch (err) {
    if (err.name === 'AbortError') throw new LookupError('TIMEOUT', 'The request timed out. Please try again.');
    throw new LookupError('NETWORK', 'Network error: could not reach the dictionary/translation service. Check your internet connection.');
  } finally {
    clearTimeout(timer);
  }
}

/** Pure: Free Dictionary API response → {term, partOfSpeech, meaning, example} or null. */
export function parseDictionary(data, word) {
  if (!Array.isArray(data) || !data.length) return null;
  const meanings = data.flatMap((e) => e.meanings || []);
  const first = meanings.find((m) => m.definitions && m.definitions.length);
  if (!first) return null;
  const defs = first.definitions;
  const allDefs = meanings.flatMap((m) => m.definitions || []);
  const example = (defs.find((d) => d.example) || allDefs.find((d) => d.example) || {}).example || '';
  return {
    term: cleanOutput(data[0].word || word, 100),
    partOfSpeech: cleanOutput(first.partOfSpeech || '', 40),
    meaning: cleanOutput(defs[0].definition || ''),
    example: cleanOutput(example)
  };
}

export async function dictionaryLookup(word) {
  const w = word.trim().toLowerCase();
  const { status, data } = await getJson(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(w)}`);
  if (status === 404) return null;
  if (status === 429) throw new LookupError('RATE_LIMIT', 'Dictionary rate limit reached. Wait a moment and try again.');
  if (status !== 200) throw new LookupError('HTTP', `Dictionary error (HTTP ${status}).`);
  return parseDictionary(data, w);
}

const decodeEntities = (s) =>
  s.replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/** Pure: MyMemory response → Bangla text (throws on quota/errors). */
export function parseMyMemory(status, data) {
  const text = data && data.responseData && data.responseData.translatedText;
  if (status === 429 || (data && (data.quotaFinished || Number(data.responseStatus) === 429)) ||
      /MYMEMORY WARNING/i.test(text || '')) {
    throw new LookupError('RATE_LIMIT', 'Free Bangla translation limit reached for today (MyMemory). Try again tomorrow.');
  }
  if (status !== 200 || Number(data && data.responseStatus) !== 200 || !text) {
    throw new LookupError('HTTP', `Translation error: ${(data && data.responseDetails) || 'HTTP ' + status}`);
  }
  return cleanOutput(decodeEntities(text));
}

export async function translateToBangla(text) {
  const q = text.slice(0, 480); // MyMemory limit is 500 bytes-ish per request
  const { status, data } = await getJson(
    `https://api.mymemory.translated.net/get?q=${encodeURIComponent(q)}&langpair=en%7Cbn`);
  return parseMyMemory(status, data);
}
