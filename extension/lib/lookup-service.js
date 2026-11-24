// Runs in the background service worker. The ONLY place that reads the API key and calls
// Gemini / Claude / OpenAI-compatible, Free Dictionary and MyMemory. Extension pages talk to it
// over a runtime port (see lookup-client.js); content scripts and web pages never see the key.
import { lookupWord, lookupSentence, translateExample, testConnection, isCachedLookup } from './lookup.js';
import { LookupError } from './providers/errors.js';
import { getProvider } from './providers/index.js';
import { getSettings } from './storage.js';
import { cleanInput } from './util.js';

// ---------- client-side rate limit: 10 lookups / minute, 100 / hour ----------
// Only lookups that would hit the network count; cached answers are free.
const LIMITS = [{ windowMs: 60_000, max: 10 }, { windowMs: 3_600_000, max: 100 }];
let stamps = null;

async function loadStamps() {
  if (stamps) return;
  try {
    const r = await chrome.storage.session.get('rateStamps'); // survives service-worker restarts
    stamps = Array.isArray(r.rateStamps) ? r.rateStamps : [];
  } catch {
    stamps = [];
  }
}

export async function takeRateToken(now = Date.now()) {
  await loadStamps();
  stamps = stamps.filter((t) => now - t < 3_600_000);
  for (const { windowMs, max } of LIMITS) {
    if (stamps.filter((t) => now - t < windowMs).length >= max) {
      throw new LookupError('LOCAL_LIMIT', 'Too many lookups, wait a moment.');
    }
  }
  stamps.push(now);
  try { await chrome.storage.session.set({ rateStamps: stamps }); } catch {}
}

// ---------- provider host permission (Claude / OpenAI-compatible are optional permissions) ----------
async function checkProviderPermission(settings) {
  if (!settings.apiKey) return;
  const p = getProvider(settings.provider);
  let origin = p.origin;
  if (p.id === 'openai' && settings.baseUrl) {
    try { origin = new URL(settings.baseUrl).origin + '/'; } catch { origin = null; }
  }
  if (!origin || !chrome.permissions || !chrome.permissions.contains) return;
  const ok = await chrome.permissions.contains({ origins: [origin + '*'] });
  if (!ok) {
    throw new LookupError('PERMISSION', `Access to ${p.label} is not allowed yet. Open Settings and press Save to allow it.`);
  }
}

const str = (v, max) => cleanInput(typeof v === 'string' ? v : '', max);

/** Handle one request on a port opened by an extension page. */
export function servePort(port) {
  let handled = false;
  port.onMessage.addListener(async (msg) => {
    if (!msg || msg.op === 'ping' || handled) return; // pings only keep the worker alive
    handled = true;
    const send = (m) => { try { port.postMessage(m); } catch {} };
    try {
      const value = await handle(msg, (bangla) => send({ type: 'partial', bangla }));
      send({ type: 'result', value });
    } catch (err) {
      send({ type: 'error', code: err.code || 'ERROR', message: err.message || String(err) });
    }
  });
}

async function handle(msg, onBangla) {
  switch (msg.op) {
    case 'word': {
      const text = str(msg.text, 500);
      const context = str(msg.context, 500);
      if (!text) throw new LookupError('BAD_INPUT', 'Nothing to look up.');
      await checkProviderPermission(await getSettings());
      if (!(await isCachedLookup('word', text, context))) await takeRateToken();
      return lookupWord(text, context);
    }
    case 'sentence': {
      const text = str(msg.text, 500);
      if (!text) throw new LookupError('BAD_INPUT', 'Nothing to look up.');
      await checkProviderPermission(await getSettings());
      if (!(await isCachedLookup('sentence', text))) await takeRateToken();
      return lookupSentence(text, onBangla);
    }
    case 'example': {
      // Bangla of an example sentence that belongs to a lookup already counted above.
      const d = msg.data || {};
      const data = {
        example: str(d.example, 500), meaning: str(d.meaning, 2000),
        bangla: str(d.bangla, 2000), contextual: !!d.contextual
      };
      if (!data.example) throw new LookupError('BAD_INPUT', 'No example to translate.');
      return translateExample(str(msg.term, 500), data);
    }
    case 'test': {
      const s = msg.settings || {};
      const settings = {
        provider: str(s.provider, 40), apiKey: typeof s.apiKey === 'string' ? s.apiKey.trim() : '',
        model: str(s.model, 100), baseUrl: str(s.baseUrl, 300)
      };
      await checkProviderPermission(settings);
      return testConnection(settings);
    }
    default:
      throw new LookupError('BAD_INPUT', 'Unknown request.');
  }
}
