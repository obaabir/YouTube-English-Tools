import { PROVIDERS, getProvider } from '../lib/providers/index.js';
import { getSettings, saveSettings, cacheCount, cacheClear } from '../lib/storage.js';
import { testConnection } from '../lib/lookup-client.js';

const $ = (id) => document.getElementById(id);
const els = {
  provider: $('provider'), apiKey: $('apiKey'), model: $('model'), baseUrl: $('baseUrl'),
  baseUrlWrap: $('baseUrlWrap'), keyHint: $('keyHint'), modelHint: $('modelHint'),
  status: $('status'), noKey: $('noKey'), cacheInfo: $('cacheInfo')
};

for (const p of Object.values(PROVIDERS)) {
  els.provider.add(new Option(p.label, p.id));
}

function setStatus(text, kind = '') {
  els.status.textContent = text;
  els.status.className = kind;
}

function refreshProviderUi() {
  const p = getProvider(els.provider.value);
  els.keyHint.textContent = p.keyHint;
  els.model.placeholder = p.defaultModel || 'e.g. gpt-4o-mini';
  els.modelHint.textContent = p.modelHint || 'Required: the model name your provider uses.';
  els.baseUrlWrap.hidden = p.id !== 'openai';
}

function readForm() {
  return {
    provider: els.provider.value,
    apiKey: els.apiKey.value.trim(),
    model: els.model.value.trim(),
    baseUrl: els.provider.value === 'openai' ? els.baseUrl.value.trim() : ''
  };
}

/**
 * Only Gemini (default), Free Dictionary and MyMemory are allowed at install. Claude, OpenAI and
 * custom Base URLs are optional permissions, requested here on the Save / Test click.
 */
async function ensureHostPermission(s) {
  if (s.provider === 'gemini') return true;
  if (s.provider === 'anthropic' || (s.provider === 'openai' && !s.baseUrl)) {
    const origin = s.provider === 'anthropic' ? 'https://api.anthropic.com/*' : 'https://api.openai.com/*';
    if (await chrome.permissions.contains({ origins: [origin] })) return true;
    const granted = await chrome.permissions.request({ origins: [origin] });
    if (!granted) setStatus('Access to that provider was not allowed.', 'err');
    return granted;
  }
  let origin;
  try {
    const u = new URL(s.baseUrl);
    if (u.protocol !== 'https:') throw new Error();
    origin = `${u.origin}/*`;
  } catch {
    setStatus('Base URL must be a valid https:// address.', 'err');
    return false;
  }
  if (await chrome.permissions.contains({ origins: [origin] })) return true;
  const granted = await chrome.permissions.request({ origins: [origin] });
  if (!granted) setStatus('Access to that Base URL was not allowed.', 'err');
  return granted;
}

async function load() {
  const s = await getSettings();
  els.provider.value = s.provider;
  els.apiKey.value = s.apiKey;
  els.model.value = s.model;
  els.baseUrl.value = s.baseUrl;
  els.noKey.hidden = !!s.apiKey;
  refreshProviderUi();
  els.cacheInfo.textContent = `${await cacheCount()} cached lookups`;
  const { prefs } = await chrome.storage.local.get('prefs');
  $('audioBackup').checked = !(prefs && prefs.audioBackup === false);
}

els.provider.addEventListener('change', refreshProviderUi);
$('toggleKey').addEventListener('click', (e) => {
  const show = els.apiKey.type === 'password';
  els.apiKey.type = show ? 'text' : 'password';
  e.target.textContent = show ? 'Hide' : 'Show';
});

$('save').addEventListener('click', async () => {
  const s = readForm();
  if (!(await ensureHostPermission(s))) return;
  await saveSettings(s);
  els.noKey.hidden = !!s.apiKey;
  setStatus(s.apiKey ? 'Saved.' : 'Saved — but no API key is set.', s.apiKey ? 'ok' : 'err');
});

$('test').addEventListener('click', async () => {
  const s = readForm();
  if (!(await ensureHostPermission(s))) return;
  setStatus('Testing…');
  const t0 = performance.now();
  try {
    await testConnection(s);
    const secs = ((performance.now() - t0) / 1000).toFixed(1);
    setStatus(`Connection works ✓ (answered in ${secs}s)`, 'ok');
  } catch (err) {
    setStatus(err.message, 'err');
  }
});

$('audioBackup').addEventListener('change', async (e) => {
  const { prefs } = await chrome.storage.local.get('prefs');
  await chrome.storage.local.set({ prefs: { ...(prefs || {}), audioBackup: e.target.checked } });
});

$('clearCache').addEventListener('click', async () => {
  await cacheClear();
  els.cacheInfo.textContent = '0 cached lookups';
});

load();

// Back: close this Settings tab, returning to the page with the panel.
$('back').addEventListener('click', async () => {
  try {
    const tab = await chrome.tabs.getCurrent();
    if (tab && tab.id != null) { await chrome.tabs.remove(tab.id); return; }
  } catch {}
  if (history.length > 1) history.back(); else window.close();
});
