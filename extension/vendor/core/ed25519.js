// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George
// generated from src/core/ed25519.ts by scripts/vendor-core.mjs — do not edit

// Ed25519 verification, by node:crypto. Used to check sign-in signatures
// (identity) and transaction witnesses (the test network). No dependency and no hand-written
// curve arithmetic on the server: OpenSSL does the maths, this file only
// wraps the raw 32-byte key from the COSE_Key in the SPKI envelope that
// node:crypto takes.

import { createPublicKey, verify } from "node:crypto";

// SubjectPublicKeyInfo for an Ed25519 key (RFC 8410 §4), less the key:
// SEQUENCE { SEQUENCE { OID 1.3.101.112 }, BIT STRING (0 unused bits) }.
const SPKI_ED25519_PREFIX = Uint8Array.from([
  0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
]);

/** True only for a valid signature. Malformed keys and signatures are false, never a throw. */
export function verifyEd25519(publicKey            , message            , signature            )          {
  if (publicKey.length !== 32 || signature.length !== 64) {
    return false;
  }
  try {
    const der = new Uint8Array(SPKI_ED25519_PREFIX.length + 32);
    der.set(SPKI_ED25519_PREFIX);
    der.set(publicKey, SPKI_ED25519_PREFIX.length);
    const key = createPublicKey({ key: Buffer.from(der), format: "der", type: "spki" });
    return verify(null, message, key, signature);
  } catch {
    return false;
  }
}
