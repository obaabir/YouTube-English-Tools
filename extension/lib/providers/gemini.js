import { openaiProvider } from './openai.js';
import { LookupError, postJson } from './errors.js';

// Google Gemini API through its OpenAI-compatible endpoint. Has a free tier:
// get a key at https://aistudio.google.com/apikey (no payment needed).
// Keys created since May 2026 are "auth keys" (they look like AQ.…); older ones look like AIza….
const BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/openai';

export const geminiProvider = {
  id: 'gemini',
  label: 'Google Gemini (free tier)',
  defaultModel: 'gemini-3.5-flash-lite',
  keyHint: 'Free key: aistudio.google.com/apikey → Create API key → Copy key (looks like AQ.… or AIza…).',
  modelHint: 'Leave empty to use gemini-3.5-flash-lite (free tier). Other free model: gemini-3.8-flash.',
  origin: 'https://generativelanguage.googleapis.com/',

  /**
   * Busy / overloaded models (HTTP 5xx) are common on the free tier, so:
   *   1. try the chosen model, and once more after a short pause if it is busy;
   *   2. then try the other free model (each model has its own capacity and quota).
   */
  complete({ apiKey, model }, system, user) {
    return withFallback(model || this.defaultModel, (m) => completeOnce(apiKey, m, system, user));
  },

  /**
   * Audio backup: send a short audio clip (base64) + instructions to Gemini's native
   * generateContent endpoint (audio is not sent through the OpenAI-compatible one). Returns text.
   */
  transcribeAudio({ apiKey, model }, { data, mimeType }, prompt) {
    return withFallback(model || this.defaultModel, async (m) => {
      const res = await postJson(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m)}:generateContent`,
        { 'x-goog-api-key': apiKey },
        {
          contents: [{ parts: [{ inlineData: { mimeType, data } }, { text: prompt }] }],
          generationConfig: { responseMimeType: 'application/json' }
        },
        90000
      );
      const cand = res.candidates && res.candidates[0];
      if (!cand) throw new LookupError('REFUSAL', 'Gemini did not return a transcript for this part.');
      const text = ((cand.content && cand.content.parts) || []).map((p) => p.text || '').join('');
      if (!text) throw new LookupError('BAD_RESPONSE', `Gemini returned no text (${cand.finishReason || 'empty'}).`);
      return text;
    });
  }
};

/**
 * Busy / overloaded models (HTTP 5xx) are common on the free tier, so:
 *   1. try the chosen model, and once more after a short pause if it is busy;
 *   2. then try the other free model (each model has its own capacity and quota).
 */
async function withFallback(first, fn) {
  const models = [first, ...FREE_MODELS.filter((m) => m !== first)];
  let lastErr;
  for (const m of models) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return await fn(m);
      } catch (err) {
        lastErr = err;
        const code = err instanceof LookupError ? err.code : '';
        if (code === 'BUSY' || code === 'TIMEOUT') {
          if (attempt === 0) { await sleep(1500); continue; } // retry same model once
          break;                                             // then next model
        }
        if (code === 'RATE_LIMIT') break;                    // other model has its own quota
        throw err;                                           // key/network/etc: don't retry
      }
    }
  }
  throw lastErr;
}

const FREE_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.8-flash'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Speed: gemini-3.8-flash thinks at "medium" by default; "low" is its fastest documented level.
// gemini-3.5-flash-lite already defaults to "minimal" (fastest), so nothing is sent for it.
const FAST_REASONING = { 'gemini-3.8-flash': 'low' };

// Which way of sending the key worked last time, so later requests don't pay for a failed try.
let useGoogHeader = false;

async function completeOnce(apiKey, model, system, user) {
  const effort = FAST_REASONING[model];
  const settings = { apiKey, model, baseUrl: BASE_URL, extraBody: effort ? { reasoning_effort: effort } : undefined };
  const goog = { ...settings, authHeaders: { 'x-goog-api-key': apiKey } };
  if (useGoogHeader) return openaiProvider.complete(goog, system, user);
  try {
    // Documented way for this endpoint: Authorization: Bearer <key>.
    return await openaiProvider.complete(settings, system, user);
  } catch (err) {
    // If the key is refused as a Bearer token, retry with Google's own API-key header (and remember).
    const keyProblem = err instanceof LookupError &&
      (err.code === 'AUTH' || (err.code === 'HTTP' && /\b(400|401)\b/.test(err.message)));
    if (!keyProblem) throw err;
    const out = await openaiProvider.complete(goog, system, user);
    useGoogHeader = true;
    return out;
  }
}
