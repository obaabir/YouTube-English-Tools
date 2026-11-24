// Provider registry. To add a provider: create a module exporting
// { id, label, defaultModel, keyHint, origin, complete(settings, system, user) → Promise<string> }
// and register it here.
import { anthropicProvider } from './anthropic.js';
import { openaiProvider } from './openai.js';
import { geminiProvider } from './gemini.js';

export const PROVIDERS = {
  [geminiProvider.id]: geminiProvider,
  [anthropicProvider.id]: anthropicProvider,
  [openaiProvider.id]: openaiProvider
};

export const getProvider = (id) => PROVIDERS[id] || geminiProvider;
export { LookupError } from './errors.js';
