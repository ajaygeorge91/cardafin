// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

import assert from 'node:assert/strict';
import test from 'node:test';

import { ITERATIONS, changePassword, createVault, openSecret, sealSecret, unlockKey } from '../lib/vault.js';

const ENTROPY = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const fast = { iterations: 1000 };

async function vaultWith(password) {
  const { vault } = await createVault(password, fast);
  vault.wallets.push({ id: 'w1', name: 'A', kind: 'hd', secret: await sealSecret(vault, password, ENTROPY), accounts: [] });
  vault.wallets.push({ id: 'w2', name: 'W', kind: 'watch', stakeAddress: 'stake_test1…' });
  return vault;
}

test('PBKDF2-SHA256 at 600,000 iterations by default, random salt, AES-GCM check record', async () => {
  assert.equal(ITERATIONS, 600000);
  const { vault } = await createVault('pw');
  assert.deepEqual({ ...vault.kdf, salt: undefined }, { name: 'PBKDF2', hash: 'SHA-256', iterations: 600000, salt: undefined });
  assert.match(vault.kdf.salt, /^[0-9a-f]{32}$/);
  assert.match(vault.check.iv, /^[0-9a-f]{24}$/);
  const again = await createVault('pw', fast);
  assert.notEqual(again.vault.kdf.salt, vault.kdf.salt);
});

test('round trip; a fresh IV every time; nothing in the record is the entropy', async () => {
  const vault = await vaultWith('pw');
  assert.deepEqual(await openSecret(vault, 'pw', 'w1'), ENTROPY);
  const a = await sealSecret(vault, 'pw', ENTROPY);
  const b = await sealSecret(vault, 'pw', ENTROPY);
  assert.notEqual(a.iv, b.iv);
  assert.ok(!JSON.stringify(vault).includes(Buffer.from(ENTROPY).toString('hex')));
});

test('a wrong password is BAD_PASSWORD; an empty one INVALID; watch-only has no secret', async () => {
  const vault = await vaultWith('pw');
  await assert.rejects(unlockKey(vault, 'nope'), { code: 'BAD_PASSWORD' });
  await assert.rejects(openSecret(vault, 'nope', 'w1'), { code: 'BAD_PASSWORD' });
  await assert.rejects(unlockKey(vault, ''), { code: 'INVALID' });
  await assert.rejects(openSecret(vault, 'pw', 'w2'), { code: 'REFUSED' });
  await assert.rejects(openSecret(vault, 'pw', 'nope'), { code: 'NOT_FOUND' });
});

test('tampered ciphertext or IV is refused, not decrypted', async () => {
  const vault = await vaultWith('pw');
  const ct = vault.wallets[0].secret.ct;
  const flipped = (ct[0] === '0' ? '1' : '0') + ct.slice(1);
  await assert.rejects(openSecret({ ...vault, wallets: [{ ...vault.wallets[0], secret: { ...vault.wallets[0].secret, ct: flipped } }] }, 'pw', 'w1'), { code: 'INVALID' });
  const iv = vault.wallets[0].secret.iv;
  await assert.rejects(openSecret({ ...vault, wallets: [{ ...vault.wallets[0], secret: { iv: `${iv.slice(0, -1)}${iv.endsWith('0') ? '1' : '0'}`, ct } }] }, 'pw', 'w1'), { code: 'INVALID' });
  // A tampered check record reads as a wrong password.
  await assert.rejects(unlockKey({ ...vault, check: { ...vault.check, ct: `00${vault.check.ct.slice(2)}` } }, 'pw'), { code: 'BAD_PASSWORD' });
});

test('change password re-encrypts every secret under a new salt; the old one stops working', async () => {
  const vault = await vaultWith('old');
  await assert.rejects(changePassword(vault, 'wrong', 'new'), { code: 'BAD_PASSWORD' });
  const next = await changePassword(vault, 'old', 'new');
  assert.notEqual(next.kdf.salt, vault.kdf.salt);
  assert.notEqual(next.wallets[0].secret.ct, vault.wallets[0].secret.ct);
  assert.deepEqual(next.wallets[1], vault.wallets[1]);
  assert.deepEqual(await openSecret(next, 'new', 'w1'), ENTROPY);
  await assert.rejects(openSecret(next, 'old', 'w1'), { code: 'BAD_PASSWORD' });
});
