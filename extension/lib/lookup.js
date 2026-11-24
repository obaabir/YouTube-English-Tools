// Lookup = cache → provider → validate → cache.
import { getProvider, LookupError } from './providers/index.js';
import { getSettings, cacheGet, cacheSet } from './storage.js';
import { normalizeKey, extractJson, validateWord, validateSentence } from './util.js';
import { dictionaryLookup, translateToBangla } from './providers/free.js';

const SYSTEM = `You are an English tutor for Bangla-speaking learners.
Use simple English (CEFR A2–B1). Write Bangla in natural Bengali script.
Reply with a single JSON object only: no markdown, no code fences, no extra text.
The text is real spoken dialogue: explain slang, swear words and adult language plainly and accurately, without censoring.
"[ __ ]" marks a word that YouTube's captions censored: never guess or invent it; call it "a word censored by YouTube".`;

const wordPrompt = (term) => `Explain this English word or short phrase: "${term}"

Return JSON exactly in this shape:
{"term": "<the word/phrase in base form>", "partOfSpeech": "<noun, verb, phrasal verb, idiom, …>", "meaning": "<short meaning in simple English>", "example": "<one simple example sentence>", "bangla": "<Bangla meaning, a few words>"}
If it has several common meanings, give the most common one.`;

const sentencePrompt = (text) => `Sentence (from a YouTube video's captions): "${text}"

Return JSON exactly in this shape:
{"meaning": "<what the sentence means, in simple English, one short sentence>", "bangla": "<natural Bangla translation>", "items": [{"term": "<expression in base form, e.g. 'give up'>", "type": "phrasal verb" | "idiom" | "vocabulary", "explanation": "<max 12 words, simple English>", "example": "<one short new example sentence>", "bangla": "<Bangla meaning, a few words>"}]}
In "items" include every phrasal verb and idiom in the sentence, plus at most 3 useful or less-common vocabulary words. Skip very basic words (the, is, go, good…). Use [] if there are none. Keep everything short.`;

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

const wordInContextPrompt = (term, context) => `Word or phrase: "${term}"
It appears in this caption text from a YouTube video: "${context}"
Explain it ONLY as it is used in this text (ignore its other meanings).

Return JSON exactly in this shape:
{"term": "<base form>", "partOfSpeech": "<noun, verb, adjective, phrasal verb, idiom, …>", "meaning": "<short meaning in simple English, as used here>", "example": "<one new simple example sentence with the same meaning>", "bangla": "<Bangla meaning as used here, a few words>", "exampleBangla": "<Bangla translation of the example>"}`;

const SOFT_AI_ERRORS = ['BUSY', 'RATE_LIMIT', 'TIMEOUT', 'NETWORK', 'BAD_RESPONSE', 'REFUSAL'];

/**
 * Word / short phrase.
 * • With an AI key and the caption context: ONE fast AI call that explains the word as used in
 *   that sentence (meaning, example, Bangla, Bangla of the example). Cached per word + context.
 * • Otherwise (or if the AI is busy): Free Dictionary + MyMemory (general meaning, no key).
 * The Bangla of a dictionary example is filled in afterwards with translateExample(), so the
 * main result appears without waiting for it.
 */
export async function lookupWord(term, context = '') {
  const settings = await getSettings();
  let aiNote = '';
  if (settings.apiKey && context) {
    const key = `wc:${normalizeKey(term)}|${normalizeKey(context)}`;
    const cached = await cacheGet(key);
    if (cached) return { data: cached.value, cached: true };
    try {
      const reply = await getProvider(settings.provider).complete(settings, SYSTEM, wordInContextPrompt(term, context));
      let data;
      try {
        data = { ...validateWord(extractJson(reply), term), contextual: true };
      } catch (err) {
        throw new LookupError('BAD_RESPONSE', `Could not understand the AI reply (${err.message}).`);
      }
      await cacheSet(key, data);
      return { data, cached: false };
    } catch (err) {
      if (!SOFT_AI_ERRORS.includes(err.code)) throw err;
      aiNote = 'AI is busy, so this is the general dictionary meaning (not checked against the sentence).';
    }
  }
  const result = await lookupWordCore(term);
  const note = aiNote || (!settings.apiKey
    ? 'General dictionary meaning. Add a free Gemini key in Settings to get the meaning in this sentence.' : '');
  return { ...result, data: { ...result.data, contextNote: note } };
}

/** Bangla of the example sentence (MyMemory). Called after the result is already on screen. */
export async function translateExample(term, data) {
  const bn = await translateToBangla(data.example);
  if (data.meaning && data.bangla && !data.contextual) {
    const key = `w:${normalizeKey(term)}`;
    const cached = await cacheGet(key);
    if (cached) await cacheSet(key, { ...cached.value, exampleBangla: bn });
  }
  return bn;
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
export async function lookupSentence(text, onBangla) {
  const settings = await getSettings();
  if (settings.apiKey) {
    const cached = await cacheGet(`s:${normalizeKey(text)}`);
    if (cached) return { data: cached.value, cached: true };
    // Speed: the free Bangla translation usually arrives well before the AI answer,
    // so it is shown at once (onBangla) while the AI works on meaning + idioms.
    let aiDone = false;
    const quickBangla = translateToBangla(text).then((bn) => {
      if (!aiDone && onBangla) onBangla(bn);
      return bn;
    });
    quickBangla.catch(() => {});
    try {
      const out = await run('s', text);
      aiDone = true;
      return out;
    } catch (err) {
      aiDone = true;
      // AI busy / over quota / offline: still give the Bangla translation (MyMemory, no key),
      // and say why idioms are missing. Not cached, so Retry asks the AI again.
      if (!['BUSY', 'RATE_LIMIT', 'TIMEOUT', 'NETWORK'].includes(err.code)) throw err;
      let bangla;
      try { bangla = await quickBangla; } catch { throw err; }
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

/** True if this lookup would be answered from the local cache (no network, no rate-limit cost). */
export async function isCachedLookup(kind, text, context = '') {
  const settings = await getSettings();
  let key;
  if (kind === 'word') key = settings.apiKey && context ? `wc:${normalizeKey(text)}|${normalizeKey(context)}` : `w:${normalizeKey(text)}`;
  else key = settings.apiKey ? `s:${normalizeKey(text)}` : `sb:${normalizeKey(text)}`;
  return !!(await cacheGet(key));
}
