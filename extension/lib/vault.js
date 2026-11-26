// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The password and what it protects. password -> PBKDF2-SHA256 (600,000
// iterations, random 16-byte salt) -> an AES-GCM-256 key, which encrypts each
// wallet's entropy under its own random 12-byte IV. A `check` record (a known
// string under the same key) tells a wrong password from a damaged vault.
//
// The derived key is a non-extractable CryptoKey and is never kept: every
// operation derives it, uses it and lets it go. Nothing here logs.

import { fail } from './storage.js';

export const ITERATIONS = 600_000;
const CHECK_TEXT = 'cardafin-wallet-vault-v1';

const subtle = () => globalThis.crypto.subtle;
const random = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n));

const toHex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
function fromHex(hex) {
  if (typeof hex !== 'string' || hex.length % 2 !== 0 || !/^[0-9a-f]*$/i.test(hex)) throw fail('INVALID', 'the vault is damaged');
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function checkPassword(password) {
  if (typeof password !== 'string' || password.length === 0) throw fail('INVALID', 'enter a password');
}

/** The AES key for a password and a stored `kdf` record. */
export async function deriveKey(password, kdf) {
  checkPassword(password);
  if (kdf?.name !== 'PBKDF2' || kdf.hash !== 'SHA-256' || !Number.isInteger(kdf.iterations) || kdf.iterations < 1) {
    throw fail('INVALID', 'the vault is damaged');
  }
  const material = await subtle().importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  return subtle().deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt: fromHex(kdf.salt), iterations: kdf.iterations },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function encrypt(key, bytes) {
  const iv = random(12);
  const ct = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv }, key, bytes));
  return { iv: toHex(iv), ct: toHex(ct) };
}

/** Decrypt a box. A wrong key or tampered bytes both fail authentication: INVALID here. */
export async function decrypt(key, box) {
  try {
    return new Uint8Array(await subtle().decrypt({ name: 'AES-GCM', iv: fromHex(box?.iv) }, key, fromHex(box?.ct)));
  } catch {
    throw fail('INVALID', 'the vault is damaged: this secret does not decrypt');
  }
}

/** A new vault header for a password: { kdf, check } (no wallets yet). */
export async function createVault(password, { iterations = ITERATIONS } = {}) {
  checkPassword(password);
  const kdf = { name: 'PBKDF2', hash: 'SHA-256', iterations, salt: toHex(random(16)) };
  const key = await deriveKey(password, kdf);
  const check = await encrypt(key, new TextEncoder().encode(CHECK_TEXT));
  return { vault: { kdf, check, wallets: [] }, key };
}

/** The key, if the password is right; BAD_PASSWORD if not. */
export async function unlockKey(vault, password) {
  if (!vault?.kdf) throw fail('NOT_FOUND', 'there is no wallet yet');
  const key = await deriveKey(password, vault.kdf);
  let text;
  try {
    text = new TextDecoder().decode(new Uint8Array(await subtle().decrypt({ name: 'AES-GCM', iv: fromHex(vault.check.iv) }, key, fromHex(vault.check.ct))));
  } catch {
    throw fail('BAD_PASSWORD', 'That password is not right.');
  }
  if (text !== CHECK_TEXT) throw fail('BAD_PASSWORD', 'That password is not right.');
  return key;
}

export const verifyPassword = async (vault, password) => {
  await unlockKey(vault, password);
};

/** Encrypt a wallet's entropy under the vault's password. */
export async function sealSecret(vault, password, entropy) {
  return encrypt(await unlockKey(vault, password), entropy);
}

/** Decrypt one wallet's entropy. The caller zeroes it when done. */
export async function openSecret(vault, password, walletId) {
  const wallet = vault?.wallets?.find((w) => w.id === walletId);
  if (!wallet) throw fail('NOT_FOUND', 'no such wallet');
  if (wallet.kind !== 'hd' || !wallet.secret) throw fail('REFUSED', 'a watch-only wallet cannot sign');
  return decrypt(await unlockKey(vault, password), wallet.secret);
}

/** A new vault: new salt, new check, every secret re-encrypted under the new password. */
export async function changePassword(vault, oldPassword, newPassword, { iterations = vault?.kdf?.iterations ?? ITERATIONS } = {}) {
  checkPassword(newPassword);
  const oldKey = await unlockKey(vault, oldPassword);
  const { vault: fresh, key: newKey } = await createVault(newPassword, { iterations: Math.max(iterations, vault.kdf.iterations) });
  const wallets = [];
  for (const wallet of vault.wallets ?? []) {
    if (wallet.kind === 'hd' && wallet.secret) {
      const secret = await decrypt(oldKey, wallet.secret);
      wallets.push({ ...wallet, secret: await encrypt(newKey, secret) });
      secret.fill(0);
    } else {
      wallets.push({ ...wallet });
    }
  }
  return { ...vault, kdf: fresh.kdf, check: fresh.check, wallets };
}
