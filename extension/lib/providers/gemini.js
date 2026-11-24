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

  async complete({ apiKey, model }, system, user) {
    const settings = { apiKey, model: model || this.defaultModel, baseUrl: BASE_URL };
    try {
      // Documented way for this endpoint: Authorization: Bearer <key>.
      return await openaiProvider.complete(settings, system, user);
    } catch (err) {
      // If the key is refused as a Bearer token, retry with Google's own API-key header.
      const keyProblem = err instanceof LookupError &&
        (err.code === 'AUTH' || (err.code === 'HTTP' && /\b(400|401)\b/.test(err.message)));
      if (!keyProblem) throw err;
      return openaiProvider.complete({ ...settings, authHeaders: { 'x-goog-api-key': apiKey } }, system, user);
    }
  }
};
