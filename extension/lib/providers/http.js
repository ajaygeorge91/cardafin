// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The one way providers talk HTTP: a timeout on every request, one retry on
// 429 / 5xx / a dropped connection, and every failure as a NETWORK error the
// message API can pass on. `fetch` and `sleep` are injected so tests run
// offline and instantly.

export class ProviderError extends Error {
  /** @param {'NETWORK'|'INVALID'} code */
  constructor(code, message, details) {
    super(message);
    this.name = 'ProviderError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

export const networkError = (message, details) => new ProviderError('NETWORK', message, details);

const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * A JSON client: request(path, { method, body, headers, raw }) -> parsed JSON
 * (or the Response when `raw`). Bodies that are plain objects go as JSON.
 */
export function httpClient({ base, fetch: fetchImpl = globalThis.fetch, timeoutMs = 15_000, retryDelayMs = 800, sleep = defaultSleep, name = 'the network' }) {
  if (typeof fetchImpl !== 'function') throw new Error('a provider needs fetch');
  async function once(url, init) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      return await fetchImpl(url, { ...init, signal: ctl.signal });
    } finally {
      clearTimeout(timer);
    }
  }
  return async function request(path, { method = 'GET', body, headers = {}, raw = false } = {}) {
    const url = base.replace(/\/$/, '') + path;
    const init = { method, headers: { accept: 'application/json', ...headers } };
    if (body instanceof Uint8Array) init.body = body;
    else if (body !== undefined) {
      init.body = JSON.stringify(body);
      init.headers['content-type'] = 'application/json';
    }
    let res;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        res = await once(url, init);
      } catch (e) {
        if (attempt === 0) {
          await sleep(retryDelayMs);
          continue;
        }
        const timedOut = e?.name === 'AbortError';
        throw networkError(timedOut ? `${name} did not answer in time` : `could not reach ${name}`, { url: path });
      }
      if ((res.status === 429 || res.status >= 500) && attempt === 0) {
        await sleep(retryDelayMs);
        continue;
      }
      break;
    }
    if (raw) return res;
    if (!res.ok) throw networkError(`${name} answered ${res.status}: ${await errorText(res)}`, { status: res.status, url: path });
    try {
      return await res.json();
    } catch {
      throw networkError(`${name} sent something that is not JSON`, { url: path });
    }
  };
}

/** The message in an error body: Koios / PostgREST { message, hint }, the console's { error: { message } }, or text. */
export async function errorText(res) {
  let t = '';
  try {
    t = await res.text();
  } catch {
    return res.statusText || 'error';
  }
  try {
    const j = JSON.parse(t);
    const m = j?.error?.message ?? j?.message ?? j?.hint ?? (typeof j === 'string' ? j : null);
    if (m) return String(m).slice(0, 500);
  } catch {
    /* not JSON */
  }
  return t.slice(0, 500) || res.statusText || 'error';
}

/** Split a list into chunks of n. */
export function chunks(list, n) {
  const out = [];
  for (let i = 0; i < list.length; i += n) out.push(list.slice(i, i + n));
  return out;
}

/** Hex <-> bytes, for submitting CBOR. */
export function hexBytes(hex) {
  if (typeof hex !== 'string' || hex.length % 2 || !/^[0-9a-fA-F]*$/.test(hex)) throw new ProviderError('INVALID', 'a transaction is hex');
  return Uint8Array.from(hex.match(/../g) ?? [], (b) => parseInt(b, 16));
}
