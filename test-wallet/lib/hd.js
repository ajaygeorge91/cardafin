// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// CIP-1852 accounts: m / 1852' / 1815' / account' / role / index.
//   role 0 — external (receiving) addresses
//   role 1 — internal (change) addresses
//   role 2 — the stake key (index 0)
//
// An account's public key (its public key ‖ chain code, 64 bytes) is what a
// wallet can hand a service so it can list every address of the account —
// role 0, 1 and 2 are soft steps, derivable from the public key alone. It
// cannot sign: spending needs the private key, which stays here.

import { blake2b224 } from './blake2b.js';
import { derivePath, formatPath, HARDENED, masterKeyFromEntropy, publicKeyOf } from './bip32.js';
import { toHex } from './bytes.js';

export const PURPOSE = 1852 + HARDENED;
export const COIN_TYPE = 1815 + HARDENED;
export const ROLE = { external: 0, internal: 1, stake: 2 };

/**
 * One account of an HD wallet, with its keys derived on demand and cached.
 * `source` is the wallet's secret, however the person had it:
 *   Uint8Array (or { entropy })   recovery-phrase entropy
 *   { master }                     a root key (root_xsk): { kL, kR, chainCode }
 *   { account, index }             one account's key (acct_xsk) — that account only
 */
export async function hdAccount(source, accountIndex, passphrase = '') {
  if (!Number.isInteger(accountIndex) || accountIndex < 0 || accountIndex >= HARDENED) {
    throw new Error('account index must be 0 … 2^31-1');
  }
  const path = [PURPOSE, COIN_TYPE, accountIndex + HARDENED];
  let account;
  if (source instanceof Uint8Array || source?.entropy) {
    account = await derivePath(await masterKeyFromEntropy(source instanceof Uint8Array ? source : source.entropy, passphrase), path);
  } else if (source?.master) {
    account = await derivePath(source.master, path);
  } else if (source?.account) {
    if (accountIndex !== (source.index ?? 0)) throw new Error(`this wallet is one account's key (account ${source.index ?? 0}): it has no other accounts`);
    account = source.account;
  } else {
    throw new Error('no wallet secret to derive from');
  }
  const roles = new Map();
  const keys = new Map();

  async function roleKey(role) {
    if (!roles.has(role)) roles.set(role, derivePath(account, [role]));
    return roles.get(role);
  }

  /** The key at role/index: what signs, its public key, its hash and its path. */
  async function key(role, index) {
    const id = `${role}/${index}`;
    if (!keys.has(id)) {
      keys.set(id, (async () => {
        const k = await derivePath(await roleKey(role), [index]);
        const publicKey = publicKeyOf(k);
        const extended = new Uint8Array(64);
        extended.set(k.kL, 0);
        extended.set(k.kR, 32);
        return { extended, publicKey, keyHash: blake2b224(publicKey), role, index, path: formatPath([...path, role, index]) };
      })());
    }
    return keys.get(id);
  }

  return {
    accountIndex,
    path: formatPath(path),
    /** 64 bytes: public key ‖ chain code. Public. */
    publicKeyHex: toHex(publicKeyOf(account)) + toHex(account.chainCode),
    key,
    stakeKey: () => key(ROLE.stake, 0),
  };
}
