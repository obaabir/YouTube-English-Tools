import { LookupError, postJson } from './errors.js';

// Any OpenAI-compatible Chat Completions endpoint (OpenAI, or another service via Base URL).
export const openaiProvider = {
  id: 'openai',
  label: 'OpenAI-compatible',
  defaultModel: '',
  defaultBaseUrl: 'https://api.openai.com/v1',
  keyHint: 'Your provider’s API key. Set the model name (required) and Base URL if not OpenAI.',
  origin: 'https://api.openai.com/',

  async complete({ apiKey, model, baseUrl, authHeaders, extraBody }, system, user) {
    if (!model) throw new LookupError('NO_KEY', 'Set a model name for the OpenAI-compatible provider in Settings.');
    const root = (baseUrl || this.defaultBaseUrl).replace(/\/+$/, '');
    const data = await postJson(
      `${root}/chat/completions`,
      authHeaders || { authorization: `Bearer ${apiKey}` },
      {
        model,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user }
        ],
        ...(extraBody || {})
      }
    );
    const text = data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
    if (!text) throw new LookupError('BAD_RESPONSE', 'The model returned an empty answer.');
    return text;
  }
};
