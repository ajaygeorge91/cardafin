// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The site's sign-in steps (auth.mjs), against a fake server and a fake
// CIP-30 wallet: what is sent where, and what a person is told.

import assert from 'node:assert/strict';
import test from 'node:test';

function fakeServer(t, routes) {
  const seen = [];
  globalThis.location = { host: 'localhost:8787' };
  globalThis.fetch = async (path, init = {}) => {
    seen.push({ path, method: init.method ?? 'GET', body: init.body ? JSON.parse(init.body) : undefined, credentials: init.credentials });
    const answer = typeof routes[path] === 'function' ? routes[path](JSON.parse(init.body ?? 'null')) : routes[path];
    const { status = 200, body = {} } = answer ?? { status: 404, body: { error: { code: 'NOT_FOUND', message: 'not found' } } };
    return { ok: status < 400, status, async json() { return body; } };
  };
  t.after(() => {
    delete globalThis.fetch;
    delete globalThis.location;
  });
  return seen;
}

function wallet({ networkId = 0, signData } = {}) {
  return {
    name: 'Cardafin Web Wallet',
    apiVersion: '1.0.0',
    async enable() {
      return {
        async getNetworkId() { return networkId; },
        async getRewardAddresses() { return ['e0aa']; },
        signData: signData ?? (async () => ({ signature: '84aa', key: 'a4bb' })),
      };
    },
  };
}

const CHALLENGE = { nonce: 'a'.repeat(64), message: 'localhost:8787 wants you to link your Cardano wallet.' };

test('api: errors from the server become ApiErrors a page can show', async (t) => {
  fakeServer(t, { '/v1/profiles/me': { status: 401, body: { error: { code: 'NOT_SIGNED_IN', message: 'sign in first' } } } });
  const { api, messageOf } = await import('./api.mjs');
  await assert.rejects(api('/v1/profiles/me'), (e) => e.status === 401 && e.code === 'NOT_SIGNED_IN');
  assert.equal(messageOf(new Error('that username is taken')), 'That username is taken.');
});

test('email steps post exactly what the server expects, with the cookie', async (t) => {
  const seen = fakeServer(t, {
    '/v1/sessions/email/start': { body: { sentTo: 'aj…@example.com', expiresAt: 1 } },
    '/v1/sessions/email/verify': { body: { signedIn: true } },
  });
  const auth = await import('./auth.mjs');
  await auth.startEmail('ajay@example.com');
  await auth.verifyEmail('ajay@example.com', '123456');
  assert.deepEqual(seen.map((s) => [s.path, s.method, s.body]), [
    ['/v1/sessions/email/start', 'POST', { email: 'ajay@example.com' }],
    ['/v1/sessions/email/verify', 'POST', { email: 'ajay@example.com', code: '123456' }],
  ]);
  assert.ok(seen.every((s) => s.credentials === 'same-origin'));
});

test('linking a wallet: a "link" challenge, signed by the wallet, sent with its name', async (t) => {
  const seen = fakeServer(t, {
    '/v1/health': { body: { network: 'Preview' } },
    '/v1/identity/challenge': { body: CHALLENGE },
    '/v1/sessions/link/wallet': { body: { account: { wallets: [{ rewardAddress: 'stake_test1…' }] } } },
  });
  const { linkWallet } = await import('./auth.mjs');
  const account = await linkWallet(wallet());
  assert.equal(account.wallets.length, 1);
  assert.deepEqual(seen[1].body, { domain: 'localhost:8787', purpose: 'link' });
  assert.deepEqual(seen[2].body, {
    nonce: CHALLENGE.nonce,
    domain: 'localhost:8787',
    signature: { signature: '84aa', key: 'a4bb' },
    label: 'Cardafin Web Wallet',
  });
});

test('a wallet on the wrong network is stopped before it is asked to sign', async (t) => {
  let signed = false;
  fakeServer(t, { '/v1/health': { body: { network: 'Preview' } } });
  const { walletSignIn } = await import('./auth.mjs');
  await assert.rejects(
    walletSignIn(wallet({ networkId: 1, signData: async () => { signed = true; return {}; } })),
    /This wallet is on Mainnet, and cardafin here runs on Preview/,
  );
  assert.equal(signed, false);
});

test('declining in the wallet is said plainly', async (t) => {
  fakeServer(t, { '/v1/health': { body: { network: 'Preview' } }, '/v1/identity/challenge': { body: CHALLENGE } });
  const { walletSignIn } = await import('./auth.mjs');
  await assert.rejects(walletSignIn(wallet({ signData: async () => { throw { code: 3, info: 'user declined' }; } })), /You declined in the wallet/);
});

test('a wallet with no profile comes back as "no-account", and is remembered for after sign-up', async (t) => {
  fakeServer(t, {
    '/v1/health': { body: { network: 'Preview' } },
    '/v1/identity/challenge': { body: CHALLENGE },
    '/v1/sessions/wallet': { body: { signedIn: false, reason: 'no-account', rewardAddress: 'stake_test1uqexample' } },
  });
  const auth = await import('./auth.mjs');
  const result = await auth.walletSignIn(wallet());
  assert.deepEqual(result, { signedIn: false, reason: 'no-account', rewardAddress: 'stake_test1uqexample' });

  const store = new Map();
  const storage = { setItem: (k, v) => store.set(k, v), getItem: (k) => store.get(k) ?? null, removeItem: (k) => store.delete(k) };
  auth.rememberPendingWallet({ rewardAddress: result.rewardAddress, label: 'Cardafin Web Wallet', key: 'cardafinweb' }, storage);
  assert.deepEqual(auth.pendingWallet(storage), { rewardAddress: 'stake_test1uqexample', label: 'Cardafin Web Wallet', key: 'cardafinweb' });
  auth.forgetPendingWallet(storage);
  assert.equal(auth.pendingWallet(storage), null);
});

test('username rules give instant feedback that matches the server\'s', async () => {
  const { usernameRules } = await import('./auth.mjs');
  assert.deepEqual(usernameRules('Ajay_George'), { length: true, characters: true, start: true, underscores: true });
  assert.deepEqual(usernameRules('aj'), { length: false, characters: true, start: true, underscores: true });
  assert.equal(usernameRules('ajy').length, true);
  assert.equal(usernameRules('1ajaygeorge').start, false);
  assert.equal(usernameRules('ajay__george').underscores, false);
  assert.equal(usernameRules('ajay-george!').characters, false);
});

test('addresses are shortened for display', async () => {
  const { shortAddress } = await import('./auth.mjs');
  assert.equal(shortAddress('stake_test1uqabcdefghijklmnopqrstuvwxyz0123456789'), 'stake_test1uqa…456789');
  assert.equal(shortAddress('short'), 'short');
});

test('password, authenticator and session calls post exactly what the server expects', async (t) => {
  const seen = fakeServer(t, {
    '/v1/sessions/password': { body: { signedIn: false, needs: 'totp', ticket: 't'.repeat(43) } },
    '/v1/sessions/totp': { body: { signedIn: true } },
    '/v1/sessions/password/set': { body: { password: { set: true } } },
    '/v1/sessions/revoke': { body: { revoked: true } },
    '/v1/sessions/unlink': { body: { account: {} } },
  });
  const auth = await import('./auth.mjs');
  const first = await auth.passwordSignIn('ajay@example.com', 'a long password');
  assert.equal(first.needs, 'totp');
  await auth.finishTotp(first.ticket, '123456');
  await auth.setPassword('new password', '');
  await auth.revokeSession('ab'.repeat(32));
  await auth.unlinkGoogle();
  assert.deepEqual(seen.map((s) => [s.path, s.body]), [
    ['/v1/sessions/password', { email: 'ajay@example.com', password: 'a long password' }],
    ['/v1/sessions/totp', { ticket: 't'.repeat(43), code: '123456' }],
    ['/v1/sessions/password/set', { password: 'new password' }],
    ['/v1/sessions/revoke', { id: 'ab'.repeat(32) }],
    ['/v1/sessions/unlink', { kind: 'google' }],
  ]);
  assert.equal(auth.googleStartUrl('link'), '/v1/sessions/google/start?mode=link');
  assert.equal(auth.googleStartUrl('anything'), '/v1/sessions/google/start?mode=signin');
});

test('sessions are named by browser and system; Google errors are sentences', async () => {
  const { describeUserAgent, googleErrorMessage } = await import('./auth.mjs');
  assert.equal(describeUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'), 'Chrome on macOS');
  assert.equal(describeUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'), 'Safari on iPhone');
  assert.equal(describeUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0'), 'Firefox on Windows');
  assert.equal(describeUserAgent(''), 'Unknown browser');
  assert.match(googleErrorMessage('google-linked-elsewhere'), /another profile/);
  assert.equal(googleErrorMessage('made-up'), null);
});
