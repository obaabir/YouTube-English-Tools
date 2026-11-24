// All data lives in chrome.storage.local: per-browser, per-profile, not synced.
const local = chrome.storage.local;

export const DEFAULT_SETTINGS = {
  provider: 'gemini',
  apiKey: '',
  model: '',     // empty → provider default
  baseUrl: ''    // OpenAI-compatible only; empty → provider default
};

export async function getSettings() {
  const { settings } = await local.get('settings');
  return { ...DEFAULT_SETTINGS, ...(settings || {}) };
}
export async function saveSettings(s) {
  await local.set({ settings: { ...DEFAULT_SETTINGS, ...s } });
}

// ---------- lookup cache ----------
const CACHE_PREFIX = 'cache:';
export async function cacheGet(key) {
  const k = CACHE_PREFIX + key;
  const r = await local.get(k);
  return r[k] || null;
}
export async function cacheSet(key, value) {
  await local.set({ [CACHE_PREFIX + key]: { value, at: Date.now() } });
}
async function cacheKeys() {
  const all = await local.get(null);
  return Object.keys(all).filter((k) => k.startsWith(CACHE_PREFIX));
}
export async function cacheCount() { return (await cacheKeys()).length; }
export async function cacheClear() { await local.remove(await cacheKeys()); }

// ---------- vocabulary ----------
export async function getVocab() {
  const { vocab } = await local.get('vocab');
  return Array.isArray(vocab) ? vocab : [];
}
const sameItem = (a, b) =>
  a.term.toLowerCase() === b.term.toLowerCase() && (a.type || '') === (b.type || '');

export async function isSaved(item) {
  return (await getVocab()).some((v) => sameItem(v, item));
}
/** Adds an item unless the same term+type exists. Returns true if added. */
export async function addVocab(item) {
  const list = await getVocab();
  if (list.some((v) => sameItem(v, item))) return false;
  list.unshift({ ...item, id: crypto.randomUUID(), addedAt: new Date().toISOString() });
  await local.set({ vocab: list });
  return true;
}
export async function removeVocab(id) {
  const list = (await getVocab()).filter((v) => v.id !== id);
  await local.set({ vocab: list });
}
