// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Importing: one box, anything a person has. Every form of the same wallet
// is derived here from one recovery phrase, and each import has to land on
// the same addresses the phrase gives — the account's stake address is the
// proof that the right key was found.

import assert from 'node:assert/strict';
import test from 'node:test';

import { encode as bech32 } from '../lib/bech32.js';
import { entropyToMnemonic } from '../lib/bip39.js';
import { derivePath, HARDENED, masterKeyFromEntropy, publicKeyOf } from '../lib/bip32.js';
import { toHex } from '../lib/bytes.js';
import { COIN_TYPE, PURPOSE } from '../lib/hd.js';
import { identifySecret } from '../lib/keys.js';
import { createWalletService } from '../lib/service.js';

const ENTROPY = Uint8Array.from({ length: 32 }, (_, i) => (i * 37 + 11) & 0xff);
const PHRASE = await entropyToMnemonic(ENTROPY);
const MASTER = await masterKeyFromEntropy(ENTROPY);
const ACCOUNT0 = await derivePath(MASTER, [PURPOSE, COIN_TYPE, HARDENED]);
const STAKE0 = await derivePath(ACCOUNT0, [2, 0]);
const cat = (...parts) => Uint8Array.from(parts.flatMap((p) => [...p]));
const xsk = (k) => cat(k.kL, k.kR, k.chainCode);

function service() {
  let data = {};
  const storage = {
    async get() { return structuredClone(data); },
    async set(patch) { data = { ...data, ...structuredClone(patch) }; },
  };
  return createWalletService({ storage, askUser: async () => true, now: () => 1000 });
}

async function refusal(promise) {
  try {
    await promise;
  } catch (error) {
    return error.message;
  }
  assert.fail('expected a refusal');
}

/** The phrase wallet's first `n` accounts' stake addresses: what every other form must match. */
async function phraseAccounts(n = 2) {
  const s = service();
  await s.wallet('importKey', [PHRASE]);
  for (let i = 1; i < n; i += 1) await s.wallet('addAccount');
  return (await s.wallet('status')).wallets[0].accounts.map((a) => a.rewardAddress);
}
const EXPECTED = await phraseAccounts(2);

test('a recovery phrase however it was copied: numbered, commas, new lines, capitals', async () => {
  const words = PHRASE.split(' ');
  const forms = [
    words.map((w, i) => `${i + 1}. ${w}`).join('\n'),
    words.join(', '),
    words.map((w, i) => `${i + 1}) ${w.toUpperCase()}`).join('  '),
    `  ${words.join('\n')}\n`,
  ];
  for (const form of forms) {
    const s = service();
    const found = await s.wallet('identify', [form]);
    assert.deepEqual(found, { type: 'phrase', label: '24-word recovery phrase' });
    const status = await s.wallet('importKey', [form, 'Copied']);
    assert.equal(status.walletName, 'Copied');
    assert.equal(status.wallets[0].source, 'phrase');
    assert.equal(status.rewardAddress, EXPECTED[0]);
  }
});

test('a 12-word phrase works; a wrong checksum or a short phrase is refused', async () => {
  const s = service();
  const twelve = await entropyToMnemonic(ENTROPY.slice(0, 16));
  assert.equal((await s.wallet('identify', [twelve])).label, '12-word recovery phrase');
  const words = PHRASE.split(' ');
  const swapped = [...words.slice(0, 22), words[23], words[22]].join(' ');
  if (swapped !== PHRASE) assert.match(await refusal(s.wallet('importKey', [swapped])), /checksum|recovery phrase/i);
  assert.ok(await refusal(s.wallet('importKey', [words.slice(0, 11).join(' ')])));
  assert.match(await refusal(s.wallet('identify', [''])), /paste/);
});

test('a root key (root_xsk or xprv) is the whole wallet: every account, as from the phrase', async () => {
  for (const hrp of ['root_xsk', 'xprv']) {
    const s = service();
    const text = bech32(hrp, xsk(MASTER));
    const found = await s.wallet('identify', [text]);
    assert.equal(found.type, 'root');
    assert.match(found.label, new RegExp(`root key \\(${hrp}\\)`));
    const status = await s.wallet('importKey', [text]);
    assert.equal(status.wallets[0].source, 'root');
    assert.equal(status.keyFormat, 'root key');
    assert.equal(status.rewardAddress, EXPECTED[0]);
    const more = await s.wallet('addAccount');
    assert.equal(more.accountIndex, 1);
    assert.equal(more.rewardAddress, EXPECTED[1]);
    assert.equal(more.accountPath, "m/1852'/1815'/1'");
  }
});

test('an unclamped "root key" is refused', async () => {
  const bad = xsk(MASTER);
  bad[0] |= 1;
  assert.match(await refusal(service().wallet('importKey', [bech32('root_xsk', bad)])), /not a root key/);
});

test('an account key (acct_xsk, with its chain code) is a one-account wallet; it has no other accounts', async () => {
  const s = service();
  const text = bech32('acct_xsk', xsk(ACCOUNT0));
  assert.equal((await s.wallet('identify', [text])).type, 'account');
  const status = await s.wallet('importKey', [text, 'Account only']);
  assert.equal(status.wallets[0].source, 'account');
  assert.equal(status.walletKind, 'hd');
  assert.equal(status.rewardAddress, EXPECTED[0]);
  assert.equal(status.wallets[0].accounts.length, 1);
  assert.match(await refusal(s.wallet('addAccount')), /one account/);
  // It still hands out its account key, like any account.
  const exported = await s.wallet('exportAccountKey');
  assert.equal(exported.hex, toHex(cat(publicKeyOf(ACCOUNT0), ACCOUNT0.chainCode)));
});

test('the stake key in every form is a single-key wallet on the account\'s stake address', async () => {
  const extended = cat(STAKE0.kL, STAKE0.kR);
  const forms = {
    stake_xsk: bech32('stake_xsk', xsk(STAKE0)),
    'stake_xsk (64 bytes)': bech32('stake_xsk', extended),
    ed25519e_sk: bech32('ed25519e_sk', extended),
    'hex 128': toHex(extended),
    'hex 192': toHex(xsk(STAKE0)),
    'cardano-cli extended .skey': JSON.stringify({
      type: 'StakeExtendedSigningKeyShelley_ed25519_bip32',
      description: '',
      cborHex: `5880${toHex(cat(extended, publicKeyOf(STAKE0), STAKE0.chainCode))}`,
    }),
  };
  for (const [name, text] of Object.entries(forms)) {
    const s = service();
    const found = await s.wallet('identify', [text]);
    assert.equal(found.type, 'key', name);
    assert.match(found.label, /^single key/, name);
    const status = await s.wallet('importKey', [text]);
    assert.equal(status.walletKind, 'key', name);
    assert.equal(status.wallets[0].source, 'key', name);
    assert.equal(status.rewardAddress, EXPECTED[0], name);
    assert.match(await refusal(s.wallet('addAccount')), /accounts/, name);
  }
});

test('a 32-byte key in every form is the same single key', async () => {
  const seed = Uint8Array.from({ length: 32 }, (_, i) => 200 - i);
  const forms = [
    bech32('ed25519_sk', seed),
    bech32('stake_sk', seed),
    bech32('addr_sk', seed),
    toHex(seed),
    toHex(seed).toUpperCase(),
    JSON.stringify({ type: 'PaymentSigningKeyShelley_ed25519', description: 'Payment Signing Key', cborHex: `5820${toHex(seed)}` }),
  ];
  const addresses = new Set();
  for (const text of forms) {
    const s = service();
    const status = await s.wallet('importKey', [text]);
    assert.equal(status.walletKind, 'key');
    addresses.add(status.rewardAddress);
  }
  assert.equal(addresses.size, 1);
});

test('public keys and strangers are refused, saying why', async () => {
  const s = service();
  const acctXvk = bech32('acct_xvk', cat(publicKeyOf(ACCOUNT0), ACCOUNT0.chainCode));
  assert.match(await refusal(s.wallet('importKey', [acctXvk])), /public/);
  assert.match(await refusal(s.wallet('importKey', [bech32('stake_vk', publicKeyOf(STAKE0))])), /public/);
  assert.match(await refusal(s.wallet('identify', ['hello there'])), /not a key/);
  assert.match(await refusal(s.wallet('identify', ['abcd'])), /hex key/);
  assert.match(await refusal(s.wallet('identify', ['{"type":"PaymentVerificationKeyShelley_ed25519","cborHex":"5820aa"}'])), /not a signing key/);
  assert.equal((await s.wallet('status')).hasKey, false);
});

test('the same wallet twice is refused, whichever form it comes in', async () => {
  const s = service();
  await s.wallet('importKey', [PHRASE, 'First']);
  assert.match(await refusal(s.wallet('importKey', [PHRASE.split(' ').join(', ')])), /already here, as “First”/);
  await s.wallet('importKey', [bech32('root_xsk', xsk(MASTER)), 'Root']);
  assert.match(await refusal(s.wallet('importKey', [bech32('xprv', xsk(MASTER))])), /already here, as “Root”/);
  await s.wallet('importKey', [bech32('acct_xsk', xsk(ACCOUNT0)), 'Acct']);
  assert.match(await refusal(s.wallet('importKey', [bech32('acct_xsk', xsk(ACCOUNT0))])), /already here, as “Acct”/);
  assert.equal((await s.wallet('status')).wallets.length, 3);
});

test('identify adds nothing; the name is optional, trimmed and kept to 40 characters', async () => {
  const s = service();
  await s.wallet('identify', [PHRASE]);
  assert.equal((await s.wallet('status')).wallets.length, 0);
  assert.equal((await s.wallet('importKey', [PHRASE])).walletName, 'Restored wallet');
  const t = service();
  assert.equal((await t.wallet('importKey', [PHRASE, `  ${'x'.repeat(60)}  `])).walletName, 'x'.repeat(40));
});

test('identifySecret hands back what it found, ready to use', async () => {
  const phrase = await identifySecret(PHRASE);
  assert.deepEqual([...phrase.entropy], [...ENTROPY]);
  const root = await identifySecret(bech32('root_xsk', xsk(MASTER)));
  assert.deepEqual([...root.master.chainCode], [...MASTER.chainCode]);
  const account = await identifySecret(bech32('acct_xsk', xsk(ACCOUNT0)));
  assert.deepEqual([...account.account.kL], [...ACCOUNT0.kL]);
});

test('an imported root or account key signs with the account\'s stake key', async () => {
  for (const text of [bech32('root_xsk', xsk(MASTER)), bech32('acct_xsk', xsk(ACCOUNT0)), bech32('stake_xsk', xsk(STAKE0))]) {
    const s = service();
    await s.wallet('importKey', [text]);
    assert.equal(await s.page('http://localhost:8787', 'enable'), true);
    const [reward] = await s.page('http://localhost:8787', 'getRewardAddresses');
    const signed = await s.page('http://localhost:8787', 'signData', [reward, toHex(new TextEncoder().encode('hello'))]);
    assert.ok(signed.key.includes(toHex(publicKeyOf(STAKE0))), text.slice(0, 10));
  }
});
