// Lookup = cache → provider → validate → cache.
import { getProvider, LookupError } from './providers/index.js';
import { getSettings, cacheGet, cacheSet } from './storage.js';
import { normalizeKey, extractJson, validateWord, validateSentence } from './util.js';
import { dictionaryLookup, translateToBangla } from './providers/free.js';

const SYSTEM = `You are an English tutor for Bangla-speaking learners.
Use simple English (CEFR A2–B1). Write Bangla in natural Bengali script.
Reply with a single JSON object only: no markdown, no code fences, no extra text.`;

const wordPrompt = (term) => `Explain this English word or short phrase: "${term}"

Return JSON exactly in this shape:
{"term": "<the word/phrase in base form>", "partOfSpeech": "<noun, verb, phrasal verb, idiom, …>", "meaning": "<short meaning in simple English>", "example": "<one simple example sentence>", "bangla": "<Bangla meaning, a few words>"}
If it has several common meanings, give the most common one.`;

const sentencePrompt = (text) => `Sentence (from a YouTube video's captions): "${text}"

Return JSON exactly in this shape:
{"meaning": "<what the sentence means, in simple English>", "bangla": "<natural Bangla translation>", "items": [{"term": "<expression in base form, e.g. 'give up'>", "type": "phrasal verb" | "idiom" | "vocabulary", "explanation": "<one short line in simple English>", "example": "<one new example sentence>", "bangla": "<Bangla meaning>"}]}
In "items" include every phrasal verb and idiom in the sentence, plus up to 5 useful or less-common vocabulary words. Skip very basic words (the, is, go, good…). Use [] if there are none.`;

async function run(kind, text) {
  const key = `${kind}:${normalizeKey(text)}`;
  const cached = await cacheGet(key);
  if (cached) return { data: cached.value, cached: true };

  const settings = await getSettings();
  if (!settings.apiKey) {
    throw new LookupError('NO_KEY', 'Add a free Gemini key in Settings to enable idiom extraction.');
  }
  const provider = getProvider(settings.provider);
  const user = kind === 'w' ? wordPrompt(text) : sentencePrompt(text);
  const reply = await provider.complete(settings, SYSTEM, user);

  let data;
  try {
    const obj = extractJson(reply);
    data = kind === 'w' ? validateWord(obj, text) : validateSentence(obj);
  } catch (err) {
    throw new LookupError('BAD_RESPONSE', `Could not understand the AI reply (${err.message}). Try again.`);
  }
  await cacheSet(key, data);
  return { data, cached: false };
}

/**
 * Word / short phrase: Free Dictionary (meaning, example) + MyMemory (Bangla). No key needed.
 * If the dictionary has no entry (e.g. some phrases) and a Gemini key is set, the AI explains it.
 */
export async function lookupWord(term) {
  const result = await lookupWordCore(term);
  const d = result.data;
  // Bangla translation of the example sentence (MyMemory, no key). Added to the cached entry.
  if (d.example && !d.exampleBangla) {
    try {
      d.exampleBangla = await translateToBangla(d.example);
      if (d.meaning && d.bangla) await cacheSet(`w:${normalizeKey(term)}`, d);
    } catch {
      // Optional extra; the main result is still shown.
    }
  }
  return result;
}

async function lookupWordCore(term) {
  const key = `w:${normalizeKey(term)}`;
  const cached = await cacheGet(key);
  if (cached) return { data: cached.value, cached: true };

  const [dictRes, bnRes] = await Promise.allSettled([dictionaryLookup(term), translateToBangla(term)]);
  const dict = dictRes.status === 'fulfilled' ? dictRes.value : null;
  const bangla = bnRes.status === 'fulfilled' ? bnRes.value : '';
  const banglaError = bnRes.status === 'rejected' ? bnRes.reason.message : '';

  if (dict && dict.meaning) {
    const data = { ...dict, bangla, banglaError };
    if (bangla) await cacheSet(key, data); // don't cache a result that is missing its Bangla
    return { data, cached: false };
  }
  const settings = await getSettings();
  if (settings.apiKey) return run('w', term);
  if (dictRes.status === 'rejected' && !bangla) throw dictRes.reason;
  if (!bangla && bnRes.status === 'rejected') throw bnRes.reason;
  return {
    data: {
      term, partOfSpeech: '', meaning: '', example: '', bangla, banglaError,
      note: 'No dictionary entry found. Add a free Gemini key in Settings to explain phrases and idioms.'
    },
    cached: false
  };
}

/**
 * Sentence: with a Gemini key → AI meaning, Bangla and idiom/phrasal-verb extraction.
 * Without a key → Bangla translation from MyMemory; the idiom section asks for a key.
 */
export async function lookupSentence(text) {
  const settings = await getSettings();
  if (settings.apiKey) {
    try {
      return await run('s', text);
    } catch (err) {
      // AI busy / over quota / offline: still give the Bangla translation (MyMemory, no key),
      // and say why idioms are missing. Not cached, so Retry asks the AI again.
      if (!['BUSY', 'RATE_LIMIT', 'TIMEOUT', 'NETWORK'].includes(err.code)) throw err;
      let bangla;
      try { bangla = await translateToBangla(text); } catch { throw err; }
      return { data: { meaning: '', bangla, items: [], aiError: err.message }, cached: false };
    }
  }

  const key = `sb:${normalizeKey(text)}`;
  const cached = await cacheGet(key);
  if (cached) return { data: cached.value, cached: true };
  const bangla = await translateToBangla(text);
  const data = { meaning: '', bangla, items: [], needsKey: true };
  await cacheSet(key, data);
  return { data, cached: false };
}

/** Tiny request to confirm the key/model work (used by Settings → Test). */
export async function testConnection(settings) {
  if (!settings.apiKey) throw new LookupError('NO_KEY', 'Paste an API key first.');
  const reply = await getProvider(settings.provider).complete(settings, SYSTEM, 'Return {"ok": true}');
  extractJson(reply);
  return true;
}
