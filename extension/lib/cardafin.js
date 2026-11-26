// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The link between the wallet and a cardafin profile (ARCHITECTURE.md, "The
// cardafin link"). No chrome.*: the engine hands in `fetch` and a
// `signData(addressHex, payloadHex)` that asks for the password, signs with
// the active account's stake key, and drops the key.
//
//   link          a `login` challenge, signed → POST /v1/sessions/wallet with client "app" → bearer token
//   profile       GET /v1/profiles/me
//   resolvePayee  POST /v1/accounts/pay-address: "@username" / email → a fresh address for that person
//   notifications GET /v1/accounts/notifications
//   unlink        POST /v1/sessions/signout with the token
//   isCardafinLogin  does a site's signData payload get the short "Sign in to cardafin" screen?
//
// Errors are `Error`s with a `code` from the message API's set (NOT_FOUND,
// INVALID, NETWORK, REFUSED) and, where the server gave one, a `reason`.

const enc = new TextEncoder();

function failure(code, message, extra = {}) {
  return Object.assign(new Error(message), { code, ...extra });
}

const toHex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

// --- the server -------------------------------------------------------------------------------

/** A server as an origin ("https://cardafin.io"): http(s) only, nothing after the host. */
export function serverOrigin(server) {
  let url;
  try {
    url = new URL(String(server ?? ''));
  } catch {
    throw failure('INVALID', 'the cardafin server must be a web address, like https://cardafin.io');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw failure('INVALID', 'the cardafin server must be an http(s) address');
  if (url.username || url.password || (url.pathname !== '/' && url.pathname !== '') || url.search || url.hash) {
    throw failure('INVALID', 'the cardafin server is just the site address, like https://cardafin.io');
  }
  return url.origin;
}

async function request(fetchFn, server, path, { method = 'GET', body, token } = {}) {
  if (typeof fetchFn !== 'function') throw failure('INVALID', 'fetch is required');
  const origin = serverOrigin(server);
  const headers = { accept: 'application/json' };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token !== undefined) {
    if (typeof token !== 'string' || !/^cfs_[A-Za-z0-9_-]{20,200}$/.test(token)) throw failure('REFUSED', 'not linked to cardafin: link again', { reason: 'signed-out' });
    headers.authorization = `Bearer ${token}`;
  }
  let res;
  try {
    res = await fetchFn(`${origin}${path}`, {
      method,
      headers,
      credentials: 'omit',
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  } catch {
    throw failure('NETWORK', `cannot reach ${origin}`);
  }
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (res.ok) return data ?? {};
  const err = data && typeof data === 'object' ? data.error ?? {} : {};
  const message = typeof err.message === 'string' && err.message ? err.message : `cardafin answered ${res.status}`;
  const reason = err.details && typeof err.details === 'object' && typeof err.details.reason === 'string' ? err.details.reason : undefined;
  const extra = { status: res.status, ...(reason ? { reason } : {}) };
  if (res.status === 401) throw failure('REFUSED', 'signed out of cardafin: link again', { ...extra, reason: 'signed-out' });
  if (res.status === 429 || err.code === 'RATE_LIMITED') throw failure('REFUSED', message, { ...extra, reason: reason ?? 'rate-limited' });
  if (reason === 'cannot-pay' || reason === 'not-found' || res.status === 404) throw failure('NOT_FOUND', message, extra);
  if (res.status >= 400 && res.status < 500) throw failure('INVALID', message, extra);
  throw failure('NETWORK', message, extra);
}

// --- the login message ---------------------------------------------------------------------------
//
// The same text src/capabilities/identity/message.ts composes, read back
// strictly: exactly these ten lines, nothing before, between or after.

const HEADLINE = ' wants you to sign in with your Cardano wallet.';
const NOTICE = "Signing proves you hold this wallet's key. It is not a transaction: it moves no funds and costs no fee.";
// host or host:port — lowercase letters, digits, dots and hyphens (message.ts DOMAIN).
const DOMAIN = /^(?=.{1,253}(:|$))[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*(:[0-9]{1,5})?$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const NETWORKS = ['Preview', 'Preprod', 'Mainnet'];

function validDomain(domain) {
  if (!DOMAIN.test(domain)) return false;
  const port = domain.split(':')[1];
  return port === undefined || (Number(port) >= 1 && Number(port) <= 65535);
}

function isoTime(text) {
  if (!ISO.test(text)) return undefined;
  const t = Date.parse(text);
  return Number.isFinite(t) && new Date(t).toISOString() === text ? t : undefined;
}

/**
 * A cardafin `login` message, parsed: `{ domain, network, nonce, issuedAt, expiresAt }`,
 * or `undefined` for anything else — another purpose, a changed or extra line, expired at `now`.
 */
export function parseLoginMessage(text, now = Date.now()) {
  if (typeof text !== 'string' || text.length > 2000) return undefined;
  const lines = text.split('\n');
  if (lines.length !== 10) return undefined;
  const [head, blank1, notice, blank2, domainLine, networkLine, purposeLine, nonceLine, issuedLine, expiresLine] = lines;
  if (!head.endsWith(HEADLINE) || blank1 !== '' || notice !== NOTICE || blank2 !== '') return undefined;
  const domain = head.slice(0, -HEADLINE.length);
  if (!validDomain(domain) || domainLine !== `Domain: ${domain}`) return undefined;
  const network = networkLine.startsWith('Network: ') ? networkLine.slice('Network: '.length) : '';
  if (!NETWORKS.includes(network)) return undefined;
  if (purposeLine !== 'Purpose: login') return undefined;
  const nonce = /^Nonce: ([0-9a-f]{64})$/.exec(nonceLine)?.[1];
  if (!nonce) return undefined;
  const issuedAt = issuedLine.startsWith('Issued At: ') ? isoTime(issuedLine.slice('Issued At: '.length)) : undefined;
  const expiresAt = expiresLine.startsWith('Expires At: ') ? isoTime(expiresLine.slice('Expires At: '.length)) : undefined;
  if (issuedAt === undefined || expiresAt === undefined || expiresAt < issuedAt) return undefined;
  if (!(expiresAt > now)) return undefined;
  return { domain, network, nonce, issuedAt, expiresAt };
}

/**
 * True only when a site's signData payload is a cardafin login message for
 * that site itself (its `Domain:` is the requesting origin's host) and that
 * site is the linked cardafin server (same scheme, host and port). Anything
 * else — another site, a look-alike, http for https, an expired or altered
 * message, no link — is false: the ordinary signData screen.
 */
export function isCardafinLogin(origin, payloadText, linkedServer, now = Date.now()) {
  if (typeof origin !== 'string' || typeof linkedServer !== 'string' || !linkedServer) return false;
  let site;
  let linked;
  try {
    site = new URL(origin);
    linked = new URL(linkedServer);
  } catch {
    return false;
  }
  if (site.protocol !== 'https:' && site.protocol !== 'http:') return false;
  if (site.origin !== linked.origin) return false;
  const parsed = parseLoginMessage(payloadText, now);
  return parsed !== undefined && parsed.domain === site.host;
}

// --- addresses ---------------------------------------------------------------------------------

const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';

function polymod(values) {
  const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) {
    const top = chk >> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i += 1) if ((top >> i) & 1) chk ^= GEN[i];
  }
  return chk;
}

/** A stake address (stake1… / stake_test1…, or its hex) → the hex CIP-30 signData takes. */
export function stakeAddressHex(stakeAddress) {
  const text = String(stakeAddress ?? '');
  if (/^e[01][0-9a-f]{56}$/i.test(text)) return text.toLowerCase();
  const m = /^(stake|stake_test)1([qpzry9x8gf2tvdw0s3jn54khce6mua7l]{6,})$/.exec(text);
  if (m) {
    const hrp = m[1];
    const data = [...m[2]].map((c) => CHARSET.indexOf(c));
    const expand = [...[...hrp].map((c) => c.charCodeAt(0) >> 5), 0, ...[...hrp].map((c) => c.charCodeAt(0) & 31)];
    if (polymod([...expand, ...data]) === 1) {
      const bytes = [];
      let acc = 0;
      let bits = 0;
      for (const v of data.slice(0, -6)) {
        acc = (acc << 5) | v;
        bits += 5;
        if (bits >= 8) {
          bits -= 8;
          bytes.push((acc >> bits) & 0xff);
        }
      }
      const header = bytes[0];
      if (bytes.length === 29 && (header === 0xe0 || header === 0xe1) && (header === 0xe1) === (hrp === 'stake')) return toHex(bytes);
    }
  }
  throw failure('INVALID', 'that is not a stake address');
}

// --- the link -------------------------------------------------------------------------------------

/**
 * Sign in to cardafin with the active account's stake key, as an app.
 * Resolves `{ token, username }`; the account must already be on a profile.
 */
export async function link({ server, fetch: fetchFn, stakeAddress, signData, label = 'Cardafin Wallet' } = {}) {
  const origin = serverOrigin(server);
  const domain = new URL(origin).host;
  const addressHex = stakeAddressHex(stakeAddress);
  if (typeof signData !== 'function') throw failure('INVALID', 'signData is required');

  const challenge = await request(fetchFn, origin, '/v1/identity/challenge', { method: 'POST', body: { domain, purpose: 'login' } });
  // Sign only what is what it says: a login message for this server, answering this nonce.
  const parsed = parseLoginMessage(challenge.message);
  if (!parsed || parsed.domain !== domain || parsed.nonce !== challenge.nonce) {
    throw failure('INVALID', `${origin} sent a sign-in message that is not for it: not signed`);
  }
  const signature = await signData(addressHex, toHex(enc.encode(challenge.message)));
  if (!signature || typeof signature.signature !== 'string' || typeof signature.key !== 'string') {
    throw failure('INVALID', 'the signature is not a CIP-30 DataSignature');
  }
  const signed = await request(fetchFn, origin, '/v1/sessions/wallet', {
    method: 'POST',
    body: { nonce: challenge.nonce, domain, signature: { signature: signature.signature, key: signature.key }, label, client: 'app' },
  });
  if (signed.signedIn !== true) {
    if (signed.reason === 'no-account') {
      throw failure('NOT_FOUND', `This account is not on a cardafin profile. Attach it at ${origin}/profile first, then link again.`, { reason: 'no-account' });
    }
    throw failure('REFUSED', 'cardafin did not sign this wallet in', { reason: signed.needs ?? signed.reason ?? 'not-signed-in' });
  }
  if (typeof signed.token !== 'string') throw failure('INVALID', `${origin} did not return an app token`);
  const me = await profile({ server: origin, token: signed.token, fetch: fetchFn });
  return { token: signed.token, username: me.username };
}

/** The linked profile: `{ username, displayName, avatarInitial }`. */
export async function profile({ server, token, fetch: fetchFn } = {}) {
  const me = await request(fetchFn, server, '/v1/profiles/me', { token });
  const username = typeof me.username === 'string' ? me.username : null;
  const displayName = typeof me.displayName === 'string' && me.displayName ? me.displayName : null;
  const initial = (displayName ?? username ?? '?').trim().charAt(0).toUpperCase() || '?';
  return { username, displayName, avatarInitial: initial };
}

/** "@username" or an email → `{ display, displayName, address, oneTime, expiresAt, via: 'cardafin' }`. */
export async function resolvePayee({ server, token, fetch: fetchFn, to } = {}) {
  const text = String(to ?? '').trim();
  if (!/^@[A-Za-z0-9_]{1,40}$/.test(text) && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) {
    throw failure('INVALID', 'pay a person as @username or by email');
  }
  const got = await request(fetchFn, server, '/v1/accounts/pay-address', { method: 'POST', body: { to: text }, token });
  if (typeof got.address !== 'string' || !/^addr(_test)?1[0-9a-z]+$/.test(got.address)) throw failure('NETWORK', 'cardafin did not return an address');
  return {
    display: typeof got.display === 'string' ? got.display : text,
    displayName: typeof got.displayName === 'string' ? got.displayName : null,
    address: got.address,
    oneTime: got.oneTime === true,
    expiresAt: Number(got.expiresAt) || null,
    via: 'cardafin',
  };
}

/**
 * News for the wallet: `{ items: [{ id, kind, text, at, href }], cursor, waiting }` —
 * payments received since `since` (pass back the last `cursor`), and money waiting on
 * one-time addresses (always, until moved). `href` is a page on the server.
 */
export async function notifications({ server, token, fetch: fetchFn, since } = {}) {
  const origin = serverOrigin(server);
  const query = Number.isSafeInteger(since) && since > 0 ? `?since=${since}` : '';
  const got = await request(fetchFn, origin, `/v1/accounts/notifications${query}`, { token });
  const items = (Array.isArray(got.items) ? got.items : [])
    .filter((i) => i && typeof i.id === 'string' && typeof i.text === 'string')
    .map((i) => ({
      id: i.id,
      kind: i.kind === 'waiting' ? 'waiting' : 'received',
      text: i.text,
      at: Number(i.at) || 0,
      // Only a path on the linked server: never a link elsewhere.
      href: typeof i.href === 'string' && /^\/(?!\/)[^\s]*$/.test(i.href) ? `${origin}${i.href}` : `${origin}/wallets`,
    }));
  return { items, cursor: Number(got.cursor) || 0, waiting: Number(got.waiting) || 0 };
}

/** End the app session on the server. Never throws for the network: the wallet forgets the link either way. */
export async function unlink({ server, token, fetch: fetchFn } = {}) {
  try {
    await request(fetchFn, server, '/v1/sessions/signout', { method: 'POST', body: {}, token });
    return { signedOut: true };
  } catch (e) {
    if (e.code === 'REFUSED' && e.reason === 'signed-out') return { signedOut: true };
    return { signedOut: false };
  }
}
