// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The wallet itself, with no browser in it: one key, its addresses, and
// CIP-30 `signData` producing a CIP-8 COSE_Sign1 + COSE_Key.
//
// The same key is the wallet's stake key and its payment key. That is a
// legal Shelley base address, and it means one pasted key is a whole wallet.
//
// Errors carry CIP-30's codes, so the page sees what a real wallet would
// send: DataSignError { code: 1 ProofGeneration | 2 AddressNotPK | 3 UserDeclined }.

import { encode as encodeBech32, decode as decodeBech32 } from './bech32.js';
import { blake2b224 } from './blake2b.js';
import { equal, fromHex, toHex } from './bytes.js';
import { encode as encodeCbor } from './cbor.js';
import { signExtended } from './ed25519.js';
import { hdAccount, ROLE } from './hd.js';
import { extendedKeyOf, publicKeyOf } from './keys.js';

export const DataSignErrorCode = { ProofGeneration: 1, AddressNotPK: 2, UserDeclined: 3 };

export class DataSignError extends Error {
  constructor(code, info) {
    super(info);
    this.code = code;
    this.info = info;
  }
}

function withHeader(header, ...credentials) {
  const out = new Uint8Array(1 + 28 * credentials.length);
  out[0] = header;
  credentials.forEach((c, i) => out.set(c, 1 + 28 * i));
  return out;
}

/** Decode an address given as hex bytes or bech32, as CIP-30 allows both. */
export function addressBytes(address) {
  const text = String(address ?? '');
  if (/^[0-9a-fA-F]+$/.test(text) && text.length % 2 === 0) return fromHex(text);
  return decodeBech32(text).bytes;
}

export function bech32Address(bytes) {
  const header = bytes[0];
  const mainnet = (header & 0x0f) === 1;
  const reward = (header & 0xf0) === 0xe0 || (header & 0xf0) === 0xf0;
  return encodeBech32(reward ? (mainnet ? 'stake' : 'stake_test') : mainnet ? 'addr' : 'addr_test', bytes);
}

export const addressOf = {
  base: (networkId, paymentHash, stakeHash) => withHeader(0x00 | networkId, paymentHash, stakeHash),
  enterprise: (networkId, paymentHash) => withHeader(0x60 | networkId, paymentHash),
  reward: (networkId, stakeHash) => withHeader(0xe0 | networkId, stakeHash),
};

/**
 * The wallet behind the CIP-30 API, for either kind of key:
 *   stake      { extended, publicKey, keyHash } — signs for the reward address
 *   payment(h) → the payment key whose hash is h, or undefined
 *   first      the first payment key: the change/receive address
 */
function makeWallet({ networkId, stake, payment, first, account }) {
  const reward = addressOf.reward(networkId, stake.keyHash);
  const base = addressOf.base(networkId, first.keyHash, stake.keyHash);
  const testnet = networkId === 0;

  const wallet = {
    networkId,
    kind: account ? 'hd' : 'key',
    accountIndex: account?.accountIndex,
    accountPath: account?.path,
    accountPublicKeyHex: account?.publicKeyHex,
    publicKeyHex: toHex(stake.publicKey),
    keyHashHex: toHex(stake.keyHash),
    rewardAddressHex: toHex(reward),
    rewardAddress: encodeBech32(testnet ? 'stake_test' : 'stake', reward),
    paymentAddressHex: toHex(base),
    paymentAddress: encodeBech32(testnet ? 'addr_test' : 'addr', base),

    /** Which key signs for `address`, if this wallet holds one. */
    async keyFor(address) {
      let bytes;
      try {
        bytes = addressBytes(address);
      } catch {
        return undefined;
      }
      const header = bytes[0];
      if ((header & 0x0f) !== networkId) return undefined;
      const type = header >> 4;
      if (type === 0x0e && bytes.length === 29 && equal(bytes.subarray(1), stake.keyHash)) {
        return { kind: 'stake', bytes, key: stake };
      }
      // Base addresses must carry this account's stake key; enterprise ones carry none.
      const isBase = type === 0x0 && bytes.length === 57 && equal(bytes.subarray(29), stake.keyHash);
      const isEnterprise = type === 0x6 && bytes.length === 29;
      if (!isBase && !isEnterprise) return undefined;
      const key = await payment(bytes.subarray(1, 29));
      return key ? { kind: isBase ? 'payment' : 'enterprise', bytes, key } : undefined;
    },

    /** Synchronous check for the two addresses every wallet has. */
    own(address) {
      let bytes;
      try {
        bytes = addressBytes(address);
      } catch {
        return undefined;
      }
      if (equal(bytes, reward)) return { kind: 'stake', bech32: wallet.rewardAddress, bytes };
      if (equal(bytes, base)) return { kind: 'payment', bech32: wallet.paymentAddress, bytes };
      return undefined;
    },

    /**
     * CIP-30 signData: `payloadHex` is signed as it is — no hashing — under
     * a protected header naming `address`, with the key that address belongs to.
     */
    async signData(address, payloadHex) {
      const found = await wallet.keyFor(address);
      if (!found) {
        throw new DataSignError(DataSignErrorCode.ProofGeneration, 'this wallet holds no key for that address');
      }
      let payload;
      try {
        payload = fromHex(String(payloadHex ?? ''));
      } catch {
        throw new DataSignError(DataSignErrorCode.ProofGeneration, 'the payload must be hex');
      }

      const protectedBytes = encodeCbor(new Map([[1, -8], ['address', found.bytes]]));
      const sigStructure = encodeCbor(['Signature1', protectedBytes, new Uint8Array(0), payload]);
      const signature = await signExtended(found.key.extended, sigStructure);

      const coseSign1 = encodeCbor([protectedBytes, new Map([['hashed', false]]), payload, signature]);
      const coseKey = encodeCbor(new Map([[1, 1], [3, -8], [-1, 6], [-2, found.key.publicKey]]));
      return { signature: toHex(coseSign1), key: toHex(coseKey) };
    },
  };
  return wallet;
}

/** A wallet for one pasted key: it is both the stake key and the only payment key. */
export async function createWallet(parsedKey, networkId) {
  if (networkId !== 0 && networkId !== 1) throw new Error('network id must be 0 (testnet) or 1 (mainnet)');
  const extended = await extendedKeyOf(parsedKey);
  const publicKey = await publicKeyOf(parsedKey);
  const single = { extended, publicKey, keyHash: blake2b224(publicKey) };
  return makeWallet({
    networkId,
    stake: single,
    first: single,
    payment: async (hash) => (equal(hash, single.keyHash) ? single : undefined),
  });
}

/** How far a recovery-phrase wallet looks for its own payment keys when asked to sign. */
export const SIGNING_WINDOW = 100;

/**
 * A wallet for one account of a recovery phrase (CIP-1852). Payment keys are
 * found by hash among the first SIGNING_WINDOW external and internal keys.
 */
export async function createHdWallet(source, accountIndex, networkId) {
  if (networkId !== 0 && networkId !== 1) throw new Error('network id must be 0 (testnet) or 1 (mainnet)');
  const account = await hdAccount(source, accountIndex);
  const stake = await account.stakeKey();
  const first = await account.key(ROLE.external, 0);
  return makeWallet({
    networkId,
    stake,
    first,
    account,
    payment: async (hash) => {
      for (let index = 0; index < SIGNING_WINDOW; index += 1) {
        for (const role of [ROLE.external, ROLE.internal]) {
          const k = await account.key(role, index);
          if (equal(k.keyHash, hash)) return k;
        }
      }
      return undefined;
    },
  });
}

/** The payload as a person should see it: text if it is text, hex if not. */
export function describePayload(payloadHex) {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(fromHex(payloadHex));
    // eslint-disable-next-line no-control-regex
    if (!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) return { kind: 'text', text };
  } catch {
    // not UTF-8: fall through
  }
  return { kind: 'hex', text: payloadHex };
}
