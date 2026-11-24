// Shared error type so the UI can show a clear message for each failure kind.
export class LookupError extends Error {
  /** @param {'NO_KEY'|'AUTH'|'RATE_LIMIT'|'BUSY'|'NETWORK'|'TIMEOUT'|'HTTP'|'REFUSAL'|'BAD_RESPONSE'|'PERMISSION'} code */
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** fetch with a timeout, mapping low-level failures to LookupError. */
export async function postJson(url, headers, body, timeoutMs = 60000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: ctrl.signal
    });
  } catch (err) {
    if (err.name === 'AbortError') throw new LookupError('TIMEOUT', 'The request timed out. Please try again.');
    throw new LookupError('NETWORK', 'Network error: could not reach the AI provider. Check your internet connection.');
  } finally {
    clearTimeout(timer);
  }
  let data = null;
  try { data = await res.json(); } catch {}
  if (!res.ok) {
    const errObj = Array.isArray(data) ? data[0] && data[0].error : data && data.error;
    const detail = (errObj && (errObj.message || errObj)) || res.statusText;
    if (res.status === 401 || res.status === 403 || /api key not valid/i.test(String(detail)))
      throw new LookupError('AUTH', `The API key was rejected (HTTP ${res.status}). Check it in Settings.`);
    if (res.status === 429)
      throw new LookupError('RATE_LIMIT', 'Rate limit or quota reached. Wait a moment and try again.');
    if ([500, 502, 503, 504].includes(res.status))
      throw new LookupError('BUSY', 'The AI service is busy right now (high demand). Please try again in a minute.');
    throw new LookupError('HTTP', `Provider error (HTTP ${res.status}): ${detail}`);
  }
  if (!data) throw new LookupError('BAD_RESPONSE', 'The provider returned an unreadable response.');
  return data;
}
