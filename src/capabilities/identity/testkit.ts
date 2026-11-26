// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// A throwaway CIP-30 signer for identity's own tests. Test code only.
//
// It signs with a key node:crypto generates per process and never writes
// down, which is how the brief's rule — no private key is ever committed —
// holds. And it can be told to get things wrong (hash the payload, sign
// with the wrong curve, put a payment address in the header, …) so every
// negative case has a well-formed signature with exactly one thing off.
//
// It shares the CBOR encoder with the verifier but nothing else. The
// independent checks are the reference vector in `fixtures.ts`, produced by
// Emurgo's message-signing library (what browser wallets use), and the test
// wallet extension in `test-wallet/`, which shares no code with src/ at all.

import { generateKeyPairSync, sign } from "node:crypto";

import { blake2b224 } from "../../core/blake2b.ts";
import { bytesToHex } from "../../core/assets.ts";
import type { CborValue } from "../../core/cbor.ts";
import { encodeCbor } from "../../core/cbor.ts";
import type { DataSignature } from "../../ports/identity.ts";

export type SignOptions = {
  /** Put this in the protected `address` header instead of the signer's own. */
  address?: Uint8Array;
  /** `true` sets `hashed: true` and signs blake2b-224(payload), as CIP-8 allows and CIP-30 login forbids. */
  hashed?: boolean;
  alg?: number;
  crv?: number;
  kty?: number;
  /** Leave the payload out of the COSE_Sign1 (detached, `null`). */
  detached?: boolean;
  /** Wrap the COSE_Sign1 in tag 18. */
  tagged?: boolean;
  /** Leave the `hashed` unprotected header out entirely. */
  omitHashedHeader?: boolean;
};

export type TestSigner = {
  publicKey: Uint8Array;
  keyHash: Uint8Array;
  /** Raw reward (stake) address bytes: header 0xe0 | network id, then the key hash. */
  rewardAddress(networkId: 0 | 1): Uint8Array;
  /** Raw enterprise payment address bytes (header 0x60 | network id). */
  paymentAddress(networkId: 0 | 1): Uint8Array;
  signData(payload: Uint8Array, networkId: 0 | 1, options?: SignOptions): DataSignature;
};

function withHeader(header: number, hash: Uint8Array): Uint8Array {
  const out = new Uint8Array(29);
  out[0] = header;
  out.set(hash, 1);
  return out;
}

export function createTestSigner(): TestSigner {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const jwk = publicKey.export({ format: "jwk" });
  const pub = new Uint8Array(Buffer.from(jwk.x ?? "", "base64url"));
  const keyHash = blake2b224(pub);

  const rewardAddress = (networkId: 0 | 1): Uint8Array => withHeader(0xe0 | networkId, keyHash);
  const paymentAddress = (networkId: 0 | 1): Uint8Array => withHeader(0x60 | networkId, keyHash);

  return {
    publicKey: pub,
    keyHash,
    rewardAddress,
    paymentAddress,
    signData(payload, networkId, options = {}) {
      const protectedMap = new Map<number | string, CborValue>([
        [1, options.alg ?? -8],
        ["address", options.address ?? rewardAddress(networkId)],
      ]);
      const protectedBytes = encodeCbor(protectedMap);
      const signedPayload = options.hashed ? blake2b224(payload) : payload;
      const toSign = encodeCbor(["Signature1", protectedBytes, new Uint8Array(0), signedPayload]);
      const signature = new Uint8Array(sign(null, toSign, privateKey));

      const unprotected = new Map<number | string, CborValue>();
      if (!options.omitHashedHeader) {
        unprotected.set("hashed", options.hashed === true);
      }
      const sign1: CborValue = [protectedBytes, unprotected, options.detached ? null : signedPayload, signature];
      const coseKey = new Map<number | string, CborValue>([
        [1, options.kty ?? 1],
        [3, -8],
        [-1, options.crv ?? 6],
        [-2, pub],
      ]);
      return {
        signature: bytesToHex(encodeCbor(options.tagged ? { tag: 18, value: sign1 } : sign1)),
        key: bytesToHex(encodeCbor(coseKey)),
      };
    },
  };
}
