// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// CIP-30 `signData` output → the parts a verifier needs.
//
// A DataSignature is two separate CBOR blobs (CIP-30, CIP-8, RFC 9052):
//
//   signature: COSE_Sign1 = [ protected: bstr .cbor { 1: -8, "address": bstr },
//                             unprotected: { ? "hashed": bool },
//                             payload: bstr,
//                             signature: bstr .size 64 ]
//   key:       COSE_Key   = { 1: 1 (OKP), ? 3: -8 (EdDSA), -1: 6 (Ed25519),
//                             -2: bstr .size 32 }
//
// This file only takes them apart and refuses anything that is not that
// shape. Whether the signature is good is `verifier.ts`'s question.

import { isHex, hexToBytes } from "../../core/assets.ts";
import type { CborMap, CborValue } from "../../core/cbor.ts";
import { COSE_SIGN1_TAG, decodeCbor, encodeCbor, isCborMap, isCborTagged } from "../../core/cbor.ts";
import { fail } from "../../core/errors.ts";
import type { Result } from "../../core/result.ts";
import { ok } from "../../core/result.ts";
import type { DataSignature } from "../../ports/identity.ts";

export type DecodedSignature = {
  /** The raw protected-header bytes, exactly as signed. Never re-encoded. */
  protectedBytes: Uint8Array;
  /** The `address` protected header: raw Shelley address bytes. */
  address: Uint8Array;
  payload: Uint8Array;
  signature: Uint8Array;
  publicKey: Uint8Array;
  /** What Ed25519 actually signed: the COSE Sig_structure (RFC 9052 §4.4). */
  signedBytes: Uint8Array;
};

// COSE labels and values used below (RFC 9052 / RFC 9053).
const HEADER_ALG = 1;
const ALG_EDDSA = -8;
const KEY_KTY = 1;
const KEY_ALG = 3;
const KEY_CRV = -1;
const KEY_X = -2;
const KTY_OKP = 1;
const CRV_ED25519 = 6;

function bad(reason: string): Result<never> {
  return fail("INVALID_SIGNATURE", `the wallet signature is not a CIP-30 DataSignature: ${reason}`, {
    reason,
  });
}

function decodeHex(hex: string, what: string): Result<CborValue> {
  if (!isHex(hex) || hex.length % 2 !== 0) {
    return bad(`${what} is not hex`);
  }
  const decoded = decodeCbor(hexToBytes(hex));
  return decoded.ok ? decoded : bad(`${what}: ${decoded.error.message}`);
}

function bytes(v: CborValue | undefined): v is Uint8Array {
  return v instanceof Uint8Array;
}

function readKey(hex: string): Result<Uint8Array> {
  const decoded = decodeHex(hex, "COSE_Key");
  if (!decoded.ok) {
    return decoded;
  }
  const key = decoded.value;
  if (!isCborMap(key)) {
    return bad("COSE_Key is not a map");
  }
  if (key.get(KEY_KTY) !== KTY_OKP) {
    return bad("COSE_Key is not an OKP key (kty must be 1)");
  }
  if (key.has(KEY_ALG) && key.get(KEY_ALG) !== ALG_EDDSA) {
    return bad("COSE_Key algorithm is not EdDSA (-8)");
  }
  if (key.get(KEY_CRV) !== CRV_ED25519) {
    return bad("COSE_Key curve is not Ed25519 (crv must be 6)");
  }
  const x = key.get(KEY_X);
  if (!bytes(x) || x.length !== 32) {
    return bad("COSE_Key public key must be 32 bytes");
  }
  return ok(x);
}

function protectedHeader(raw: Uint8Array): Result<CborMap> {
  const decoded = decodeCbor(raw);
  if (!decoded.ok) {
    return bad(`protected header: ${decoded.error.message}`);
  }
  return isCborMap(decoded.value) ? ok(decoded.value) : bad("protected header is not a map");
}

/** The bytes Ed25519 signed: ["Signature1", protected, external_aad, payload]. */
export function sigStructure(protectedBytes: Uint8Array, payload: Uint8Array): Uint8Array {
  // CIP-30 uses no external_aad: it is the empty byte string, not omitted.
  return encodeCbor(["Signature1", protectedBytes, new Uint8Array(0), payload]);
}

export function decodeDataSignature(input: DataSignature): Result<DecodedSignature> {
  const decoded = decodeHex(input.signature, "COSE_Sign1");
  if (!decoded.ok) {
    return decoded;
  }
  let sign1 = decoded.value;
  if (isCborTagged(sign1)) {
    // decodeCbor accepts no other tag, but say so rather than assume it.
    if (sign1.tag !== COSE_SIGN1_TAG) {
      return bad(`unexpected tag ${sign1.tag}`);
    }
    sign1 = sign1.value;
  }
  if (!Array.isArray(sign1) || sign1.length !== 4) {
    return bad("COSE_Sign1 must be a four-item array");
  }
  const [protectedBytes, unprotected, payload, signature] = sign1;

  if (!bytes(protectedBytes)) {
    return bad("protected header must be a byte string");
  }
  const headers = protectedHeader(protectedBytes);
  if (!headers.ok) {
    return headers;
  }
  if (headers.value.get(HEADER_ALG) !== ALG_EDDSA) {
    return bad("protected header algorithm is not EdDSA (-8)");
  }
  const address = headers.value.get("address");
  if (!bytes(address)) {
    return bad("protected header carries no address");
  }

  if (!isCborMap(unprotected)) {
    return bad("unprotected header must be a map");
  }
  const hashed = unprotected.get("hashed");
  if (hashed !== undefined && typeof hashed !== "boolean") {
    return bad("the \"hashed\" header must be a boolean");
  }
  if (hashed === true) {
    // CIP-30 signs the payload as it is. A hashed payload means the message
    // itself never reached the signature, so there is nothing to compare.
    return bad("the payload was hashed; CIP-30 login signs the message itself");
  }

  if (payload === null) {
    return bad("the payload is detached; it must travel inside the COSE_Sign1");
  }
  if (!bytes(payload)) {
    return bad("payload must be a byte string");
  }
  if (!bytes(signature) || signature.length !== 64) {
    return bad("an Ed25519 signature is 64 bytes");
  }

  const publicKey = readKey(input.key);
  if (!publicKey.ok) {
    return publicKey;
  }

  return ok({
    protectedBytes,
    address,
    payload,
    signature,
    publicKey: publicKey.value,
    signedBytes: sigStructure(protectedBytes, payload),
  });
}
