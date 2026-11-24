import { openaiProvider } from './openai.js';
import { LookupError } from './errors.js';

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
  async complete({ apiKey, model }, system, user) {
    const first = model || this.defaultModel;
    const models = [first, ...FREE_MODELS.filter((m) => m !== first)];
    let lastErr;
    for (const m of models) {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          return await completeOnce(apiKey, m, system, user);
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
};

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
