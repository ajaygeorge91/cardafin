// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// lib/cardafin.js against a fake fetch: the link, the profile, paying by
// name, notifications, unlinking, and which signData payloads get the
// one-tap "Sign in to cardafin" screen.

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  isCardafinLogin,
  link,
  notifications,
  parseLoginMessage,
  profile,
  resolvePayee,
  serverOrigin,
  stakeAddressHex,
  unlink,
} from '../lib/cardafin.js';

const NOW = Date.parse('2026-11-25T12:00:00.000Z');
const NONCE = 'ab'.repeat(32);
const TOKEN = `cfs_${'x'.repeat(43)}`;
const STAKE_HEX = `e0${'11'.repeat(28)}`;

/** The message src/capabilities/identity/message.ts composes. */
function loginMessage({ domain = 'cardafin.io', purpose = 'login', network = 'Preview', nonce = NONCE, issuedAt = NOW - 60_000, expiresAt = NOW + 240_000, headlineDomain = domain } = {}) {
  const headline = {
    login: 'wants you to sign in with your Cardano wallet.',
    link: 'wants you to link your Cardano wallet to your account.',
    'proof-of-holding': 'wants you to prove that you hold this Cardano wallet.',
  }[purpose];
  return [
    `${headlineDomain} ${headline}`,
    '',
    "Signing proves you hold this wallet's key. It is not a transaction: it moves no funds and costs no fee.",
    '',
    `Domain: ${domain}`,
    `Network: ${network}`,
    `Purpose: ${purpose}`,
    `Nonce: ${nonce}`,
    `Issued At: ${new Date(issuedAt).toISOString()}`,
    `Expires At: ${new Date(expiresAt).toISOString()}`,
  ].join('\n');
}

/** A fake fetch: routes by "METHOD path" to handlers; records every call. */
function fakeServer(routes) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const u = new URL(url);
    const key = `${init.method ?? 'GET'} ${u.pathname}`;
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ url, key, body, headers: init.headers ?? {}, credentials: init.credentials });
    const handler = routes[key];
    if (!handler) return json(404, { error: { code: 'NOT_FOUND', message: 'not found' } });
    return handler({ url: u, body, headers: init.headers ?? {} });
  };
  return { fetch, calls };
}

function json(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

const hexToText = (hex) => new TextDecoder().decode(Uint8Array.from(hex.match(/../g), (b) => parseInt(b, 16)));

// --- isCardafinLogin --------------------------------------------------------------------------------

test('isCardafinLogin: the linked server asking to sign its own login message gets the short screen', () => {
  assert.equal(isCardafinLogin('https://cardafin.io', loginMessage(), 'https://cardafin.io', NOW), true);
  assert.equal(isCardafinLogin('https://cardafin.io', loginMessage(), 'https://cardafin.io/', NOW), true, 'a trailing slash on the linked server is the same origin');
  assert.equal(isCardafinLogin('http://localhost:8787', loginMessage({ domain: 'localhost:8787' }), 'http://localhost:8787', NOW), true, 'the dev console');
  assert.equal(isCardafinLogin('https://cardafin.io:443', loginMessage(), 'https://cardafin.io', NOW), true, 'the default port is the same origin');
});

test('isCardafinLogin: another site, look-alikes and a message for another domain are the ordinary screen', () => {
  const msg = loginMessage();
  assert.equal(isCardafinLogin('https://evil.example', msg, 'https://cardafin.io', NOW), false, 'another site replaying cardafin’s message');
  assert.equal(isCardafinLogin('https://cardafin.io.evil.example', msg, 'https://cardafin.io', NOW), false);
  assert.equal(isCardafinLogin('https://cardafin.io.evil.example', loginMessage({ domain: 'cardafin.io.evil.example' }), 'https://cardafin.io', NOW), false, 'a look-alike with its own message');
  assert.equal(isCardafinLogin('https://cardafln.io', loginMessage({ domain: 'cardafln.io' }), 'https://cardafin.io', NOW), false);
  assert.equal(isCardafinLogin('https://xn--cardafn-u2a.io', loginMessage({ domain: 'xn--cardafn-u2a.io' }), 'https://cardafin.io', NOW), false, 'punycode look-alike');
  assert.equal(isCardafinLogin('https://www.cardafin.io', loginMessage({ domain: 'www.cardafin.io' }), 'https://cardafin.io', NOW), false, 'a subdomain is another origin');
  assert.equal(isCardafinLogin('https://cardafin.io', loginMessage({ domain: 'other.example' }), 'https://cardafin.io', NOW), false, 'the linked server asking to sign a message for another domain');
  assert.equal(isCardafinLogin('https://cardafin.io', loginMessage({ domain: 'cardafin.io:8443' }), 'https://cardafin.io', NOW), false, 'another port in the message');
  assert.equal(isCardafinLogin('https://cardafin.io:8443', loginMessage({ domain: 'cardafin.io:8443' }), 'https://cardafin.io', NOW), false, 'another port is another origin');
  assert.equal(isCardafinLogin('https://cardafin.io', loginMessage({ headlineDomain: 'other.example' }), 'https://cardafin.io', NOW), false, 'headline and Domain: disagree');
});

test('isCardafinLogin: http vs https never match', () => {
  assert.equal(isCardafinLogin('http://cardafin.io', loginMessage(), 'https://cardafin.io', NOW), false);
  assert.equal(isCardafinLogin('https://cardafin.io', loginMessage(), 'http://cardafin.io', NOW), false);
  assert.equal(isCardafinLogin('chrome-extension://abc', loginMessage({ domain: 'abc' }), 'chrome-extension://abc', NOW), false, 'only web origins');
});

test('isCardafinLogin: expired, other purposes, changed or extra lines are the ordinary screen', () => {
  const ok = (m) => isCardafinLogin('https://cardafin.io', m, 'https://cardafin.io', NOW);
  assert.equal(ok(loginMessage({ issuedAt: NOW - 600_000, expiresAt: NOW - 300_000 })), false, 'expired');
  assert.equal(ok(loginMessage({ expiresAt: NOW })), false, 'expiring this instant');
  assert.equal(ok(loginMessage({ issuedAt: NOW, expiresAt: NOW - 1 })), false, 'expires before it was issued');
  assert.equal(ok(loginMessage({ purpose: 'link' })), false, 'a link message adds a wallet: never one-tap');
  assert.equal(ok(loginMessage({ purpose: 'proof-of-holding' })), false);
  assert.equal(ok(loginMessage({ network: 'Testnet' })), false);
  assert.equal(ok(loginMessage({ nonce: 'AB'.repeat(32) })), false, 'nonce is lowercase hex');
  assert.equal(ok(loginMessage({ nonce: 'ab'.repeat(31) })), false, 'nonce is 64 hex');
  const m = loginMessage();
  assert.equal(ok(`${m}\n`), false, 'a trailing newline');
  assert.equal(ok(`${m}\nSend 1000 ADA to addr1…`), false, 'an extra line after');
  assert.equal(ok(`Note: ignore\n${m}`), false, 'an extra line before');
  assert.equal(ok(m.replace('Purpose: login', 'Purpose: login\nPurpose: link')), false, 'an extra line between');
  assert.equal(ok(m.replace(/\n/g, '\r\n')), false, 'CRLF');
  assert.equal(ok(m.replace('moves no funds', 'moves all funds')), false, 'the notice changed');
  assert.equal(ok(m.replace(/Issued At: .*/, 'Issued At: yesterday')), false, 'a date that is not ISO');
  assert.equal(ok(m.replace(/Domain: .*/, 'Domain:  cardafin.io')), false);
  assert.equal(ok(''), false);
  assert.equal(ok(undefined), false);
  assert.equal(isCardafinLogin('https://cardafin.io', m, '', NOW), false, 'not linked');
  assert.equal(isCardafinLogin('https://cardafin.io', m, null, NOW), false);
  assert.equal(isCardafinLogin('not a url', m, 'https://cardafin.io', NOW), false);
  assert.equal(isCardafinLogin('https://cardafin.io', m, 'https://cardafin.io', NOW), true, 'and the original still passes');
});

test('parseLoginMessage reads what message.ts writes', () => {
  assert.deepEqual(parseLoginMessage(loginMessage({ domain: 'localhost:8804' }), NOW), {
    domain: 'localhost:8804',
    network: 'Preview',
    nonce: NONCE,
    issuedAt: NOW - 60_000,
    expiresAt: NOW + 240_000,
  });
  assert.equal(parseLoginMessage(loginMessage({ domain: 'Cardafin.io' }), NOW), undefined, 'domains are lowercase');
  assert.equal(parseLoginMessage(loginMessage({ domain: 'cardafin.io:0' }), NOW), undefined, 'port 0');
});

// --- link -------------------------------------------------------------------------------------------

function linkServer({ signedIn = true, reason, message, username = 'alice_k' } = {}) {
  let issued;
  return fakeServer({
    'POST /v1/identity/challenge': ({ body }) => {
      issued = { nonce: NONCE, message: message ?? loginMessage({ domain: body.domain, issuedAt: Date.now(), expiresAt: Date.now() + 300_000 }) };
      return json(200, { ...issued, domain: body.domain, purpose: body.purpose });
    },
    'POST /v1/sessions/wallet': ({ body }) =>
      json(200, signedIn ? { signedIn: true, client: body.client, token: TOKEN, account: {} } : { signedIn: false, reason }),
    'GET /v1/profiles/me': ({ headers }) =>
      headers.authorization === `Bearer ${TOKEN}` ? json(200, { username, displayName: 'Alice Kim', session: { client: 'app' } }) : json(401, { error: { code: 'NOT_SIGNED_IN', message: 'sign in first' } }),
  });
}

test('link: a login challenge for the server’s host, signed with the stake key, an app session, the username', async () => {
  const server = linkServer();
  const signed = [];
  const signData = async (addressHex, payloadHex) => {
    signed.push({ addressHex, text: hexToText(payloadHex) });
    return { signature: '84aa', key: 'a401' };
  };
  const linked = await link({ server: 'http://localhost:8804/', fetch: server.fetch, stakeAddress: STAKE_HEX, signData });
  assert.deepEqual(linked, { token: TOKEN, username: 'alice_k' });
  assert.deepEqual(server.calls[0].body, { domain: 'localhost:8804', purpose: 'login' });
  assert.equal(signed.length, 1);
  assert.equal(signed[0].addressHex, STAKE_HEX);
  assert.match(signed[0].text, /^localhost:8804 wants you to sign in/);
  assert.deepEqual(server.calls[1].body, { nonce: NONCE, domain: 'localhost:8804', signature: { signature: '84aa', key: 'a401' }, label: 'Cardafin Wallet', client: 'app' });
  assert.equal(server.calls[2].headers.authorization, `Bearer ${TOKEN}`);
  assert.ok(server.calls.every((c) => c.credentials === 'omit'), 'never cookies');
  assert.ok(server.calls.every((c) => c.url.startsWith('http://localhost:8804/v1/')));
});

test('link: an account on no profile says to attach it on the site first', async () => {
  const server = linkServer({ signedIn: false, reason: 'no-account' });
  await assert.rejects(
    link({ server: 'https://cardafin.io', fetch: server.fetch, stakeAddress: STAKE_HEX, signData: async () => ({ signature: '84', key: 'a4' }) }),
    (e) => e.code === 'NOT_FOUND' && e.reason === 'no-account' && e.message.includes('https://cardafin.io/profile'),
  );
});

test('link: refuses to sign a message that is not a login for that server', async () => {
  let asked = 0;
  const signData = async () => {
    asked++;
    return { signature: '84', key: 'a4' };
  };
  for (const message of [loginMessage({ domain: 'evil.example', issuedAt: Date.now(), expiresAt: Date.now() + 1e5 }), loginMessage({ domain: 'cardafin.io', purpose: 'link', issuedAt: Date.now(), expiresAt: Date.now() + 1e5 }), 'Send me your coins']) {
    const server = linkServer({ message });
    await assert.rejects(link({ server: 'https://cardafin.io', fetch: server.fetch, stakeAddress: STAKE_HEX, signData }), (e) => e.code === 'INVALID');
  }
  assert.equal(asked, 0, 'nothing was signed');
});

test('link: bad input, an unreachable server, a declined signature', async () => {
  const server = linkServer();
  const signData = async () => ({ signature: '84', key: 'a4' });
  await assert.rejects(link({ server: 'ftp://cardafin.io', fetch: server.fetch, stakeAddress: STAKE_HEX, signData }), (e) => e.code === 'INVALID');
  await assert.rejects(link({ server: 'https://cardafin.io/profile', fetch: server.fetch, stakeAddress: STAKE_HEX, signData }), (e) => e.code === 'INVALID');
  await assert.rejects(link({ server: 'https://cardafin.io', fetch: server.fetch, stakeAddress: 'addr_test1qxyz', signData }), (e) => e.code === 'INVALID');
  await assert.rejects(
    link({ server: 'https://cardafin.io', fetch: async () => { throw new TypeError('fetch failed'); }, stakeAddress: STAKE_HEX, signData }),
    (e) => e.code === 'NETWORK',
  );
  const declined = Object.assign(new Error('wrong password'), { code: 'BAD_PASSWORD' });
  await assert.rejects(link({ server: 'https://cardafin.io', fetch: server.fetch, stakeAddress: STAKE_HEX, signData: async () => { throw declined; } }), (e) => e === declined, 'the engine’s error passes through');
});

test('stakeAddressHex: bech32 stake addresses, checksum and network checked; hex as it is', () => {
  // e0 / e1 and 28 bytes of 0x11, as web/bech32.mjs encodes them.
  const testnet = 'stake_test1uqg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zygxtxu2s';
  const mainnet = 'stake1uyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zygppv7wd';
  assert.equal(stakeAddressHex(testnet), STAKE_HEX);
  assert.equal(stakeAddressHex(mainnet), `e1${'11'.repeat(28)}`);
  assert.equal(stakeAddressHex(STAKE_HEX.toUpperCase()), STAKE_HEX);
  assert.throws(() => stakeAddressHex(`${testnet.slice(0, -1)}q`), (e) => e.code === 'INVALID', 'a bad checksum');
  assert.throws(() => stakeAddressHex(`stake1${testnet.slice('stake_test1'.length)}`), (e) => e.code === 'INVALID', 'the other network’s prefix');
  assert.throws(() => stakeAddressHex(`addr_test1${'q'.repeat(50)}`), (e) => e.code === 'INVALID');
});

// --- with a token ----------------------------------------------------------------------------------

test('profile: username, display name and the initial for the avatar', async () => {
  const server = linkServer();
  assert.deepEqual(await profile({ server: 'https://cardafin.io', token: TOKEN, fetch: server.fetch }), { username: 'alice_k', displayName: 'Alice Kim', avatarInitial: 'A' });
  await assert.rejects(profile({ server: 'https://cardafin.io', token: `cfs_${'y'.repeat(43)}`, fetch: server.fetch }), (e) => e.code === 'REFUSED' && e.reason === 'signed-out');
  await assert.rejects(profile({ server: 'https://cardafin.io', token: 'not-a-token', fetch: server.fetch }), (e) => e.code === 'REFUSED');
});

test('resolvePayee: @username or email → a cardafin address; who cannot be paid is NOT_FOUND; limits are REFUSED', async () => {
  const addr = `addr_test1${'q'.repeat(50)}`;
  const server = fakeServer({
    'POST /v1/accounts/pay-address': ({ body, headers }) => {
      assert.equal(headers.authorization, `Bearer ${TOKEN}`);
      if (body.to === '@bob_b') return json(200, { display: '@bob_b', displayName: null, address: addr, oneTime: true, expiresAt: NOW + 900_000 });
      if (body.to === '@busy') return json(429, { error: { code: 'RATE_LIMITED', message: 'too many', details: { reason: 'pay-address-rate' } } });
      if (body.to === '@weird') return json(200, { display: '@weird', address: 'javascript:alert(1)' });
      return json(400, { error: { code: 'INVALID_REQUEST', message: `${body.to} cannot be paid through cardafin yet`, details: { reason: 'cannot-pay' } } });
    },
  });
  const args = { server: 'https://cardafin.io', token: TOKEN, fetch: server.fetch };
  assert.deepEqual(await resolvePayee({ ...args, to: ' @bob_b ' }), { display: '@bob_b', displayName: null, address: addr, oneTime: true, expiresAt: NOW + 900_000, via: 'cardafin' });
  await assert.rejects(resolvePayee({ ...args, to: 'carol@example.com' }), (e) => e.code === 'NOT_FOUND' && e.reason === 'cannot-pay' && /cannot be paid through cardafin yet/.test(e.message));
  await assert.rejects(resolvePayee({ ...args, to: '@busy' }), (e) => e.code === 'REFUSED' && e.reason === 'pay-address-rate');
  await assert.rejects(resolvePayee({ ...args, to: '@weird' }), (e) => e.code === 'NETWORK');
  await assert.rejects(resolvePayee({ ...args, to: 'bob_b' }), (e) => e.code === 'INVALID', 'a name without @ is not sent');
  await assert.rejects(resolvePayee({ ...args, to: 'addr_test1qxyz' }), (e) => e.code === 'INVALID', 'an address is not a payee');
  assert.equal(server.calls.length, 4);
});

test('notifications: the cursor goes out, items come back with links on the linked server only', async () => {
  const server = fakeServer({
    'GET /v1/accounts/notifications': ({ url }) =>
      json(200, {
        items: [
          { id: 'received:p1', kind: 'received', at: 5, text: '@bob sent you 10.00 ₳', href: '/wallets', assets: {} },
          { id: 'waiting:p2', kind: 'waiting', at: 4, text: '7.00 ₳ waiting to be moved', href: '//evil.example/x' },
          { id: 'waiting:p3', kind: 'waiting', at: 3, text: 'x', href: 'https://evil.example' },
        ],
        cursor: Number(url.searchParams.get('since') ?? 0) + 5,
        waiting: 2,
      }),
  });
  const got = await notifications({ server: 'https://cardafin.io', token: TOKEN, fetch: server.fetch, since: 100 });
  assert.equal(new URL(server.calls[0].url).search, '?since=100');
  assert.deepEqual(got, {
    items: [
      { id: 'received:p1', kind: 'received', at: 5, text: '@bob sent you 10.00 ₳', href: 'https://cardafin.io/wallets' },
      { id: 'waiting:p2', kind: 'waiting', at: 4, text: '7.00 ₳ waiting to be moved', href: 'https://cardafin.io/wallets' },
      { id: 'waiting:p3', kind: 'waiting', at: 3, text: 'x', href: 'https://cardafin.io/wallets' },
    ],
    cursor: 105,
    waiting: 2,
  });
  await notifications({ server: 'https://cardafin.io', token: TOKEN, fetch: server.fetch });
  assert.equal(new URL(server.calls[1].url).search, '', 'no cursor: everything');
});

test('unlink: signs the app session out; a dead token or an unreachable server still lets the wallet forget it', async () => {
  const server = fakeServer({
    'POST /v1/sessions/signout': ({ headers }) => (headers.authorization === `Bearer ${TOKEN}` ? json(200, { signedIn: false }) : json(401, { error: { code: 'NOT_SIGNED_IN', message: 'x' } })),
  });
  assert.deepEqual(await unlink({ server: 'https://cardafin.io', token: TOKEN, fetch: server.fetch }), { signedOut: true });
  assert.equal(server.calls[0].key, 'POST /v1/sessions/signout');
  assert.deepEqual(await unlink({ server: 'https://cardafin.io', token: `cfs_${'z'.repeat(43)}`, fetch: server.fetch }), { signedOut: true });
  assert.deepEqual(await unlink({ server: 'https://cardafin.io', token: TOKEN, fetch: async () => { throw new TypeError('offline'); } }), { signedOut: false });
});

test('serverOrigin: just the site', () => {
  assert.equal(serverOrigin('https://Cardafin.io/'), 'https://cardafin.io');
  assert.equal(serverOrigin('http://localhost:8787'), 'http://localhost:8787');
  for (const bad of ['cardafin.io', 'https://cardafin.io/x', 'https://u:p@cardafin.io', 'https://cardafin.io/?a=1', 'javascript:alert(1)', '']) {
    assert.throws(() => serverOrigin(bad), (e) => e.code === 'INVALID', bad);
  }
});
