import { LookupError, postJson } from './errors.js';

// Models that accept the server-side refusal fallback parameter.
const FALLBACK_MODELS = /^claude-(opus-5-5|sonnet-5-5|fable-5-2|fable-5-1|opus-5)$/;

export const anthropicProvider = {
  id: 'anthropic',
  label: 'Anthropic (Claude)',
  defaultModel: 'claude-opus-5-5',
  keyHint: 'Paid API. Starts with sk-ant-… (console.anthropic.com → API keys)',
  modelHint: 'Leave empty to use claude-opus-5-5. Cheaper option: claude-haiku-5-5.',
  origin: 'https://api.anthropic.com/',

  async complete({ apiKey, model }, system, user) {
    const m = model || this.defaultModel;
    const headers = {
      'x-api-key': apiKey,
      'anthropic-version': '2026-10-21',
      // Required for calls made directly from a browser/extension page.
      'anthropic-dangerous-direct-browser-access': 'true'
    };
    const body = {
      model: m,
      max_tokens: 16000,
      // Short dictionary-style answers: low effort keeps them fast and cheap.
      output_config: { effort: 'low' },
      system,
      messages: [{ role: 'user', content: user }]
    };
    if (FALLBACK_MODELS.test(m)) {
      headers['anthropic-beta'] = 'server-side-fallback-2026-07-01';
      body.fallbacks = 'default';
    }
    const data = await postJson('https://api.anthropic.com/v1/messages', headers, body);
    if (data.stop_reason === 'refusal') {
      throw new LookupError('REFUSAL', 'The model declined this request. Try a different selection.');
    }
    const text = (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
    if (!text) throw new LookupError('BAD_RESPONSE', 'The model returned an empty answer.');
    return text;
  }
};
