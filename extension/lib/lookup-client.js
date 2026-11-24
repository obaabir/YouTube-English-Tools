// Used by extension pages (panel, settings). Sends lookups to the background service worker,
// which holds the API key and makes every network call. Same function names as lookup.js.

function lookupError(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

function call(msg, onPartial) {
  return new Promise((resolve, reject) => {
    let port;
    try {
      port = chrome.runtime.connect({ name: 'ytet-lookup' });
    } catch {
      reject(lookupError('NETWORK', 'The extension was updated. Reload this page and try again.'));
      return;
    }
    let done = false;
    // Keep the service worker awake during slow AI answers.
    const ping = setInterval(() => { try { port.postMessage({ op: 'ping' }); } catch {} }, 20000);
    const finish = (fn, v) => {
      if (done) return;
      done = true;
      clearInterval(ping);
      try { port.disconnect(); } catch {}
      fn(v);
    };
    port.onMessage.addListener((m) => {
      if (!m) return;
      if (m.type === 'partial') { if (onPartial) onPartial(m.bangla); }
      else if (m.type === 'result') finish(resolve, m.value);
      else if (m.type === 'error') finish(reject, lookupError(m.code, m.message));
    });
    port.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      finish(reject, lookupError('NETWORK', 'The lookup was interrupted. Please try again.'));
    });
    port.postMessage(msg);
  });
}

export const lookupWord = (text, context) => call({ op: 'word', text, context });
export const lookupSentence = (text, onBangla) => call({ op: 'sentence', text }, onBangla);
export const translateExample = (term, data) => call({ op: 'example', term, data });
export const testConnection = (settings) => call({ op: 'test', settings });
/** Audio backup: {mode:'fix'|'fill', data (base64 WebM), mime, secs, lines?} → {lines} | {segments} */
export const audioTranscribe = (payload) => call({ op: 'audio', ...payload });
