// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George
// generated from src/core/account-key.ts by scripts/vendor-core.mjs — do not edit

// Account public keys as people bring them: exported from a wallet or from
// cardano-address, pasted into a box. Public keys only — a private key or a
// recovery phrase is refused with a warning, never parsed.
//
//   acct_xvk1…   CIP-5: account extended verification key (64 bytes)
//   xpub1…       the same 64 bytes under the older "xpub" prefix
//   128 hex      public key ‖ chain code (CML's raw bytes, CIP-104's format)
//
// The chain code is what lets the key derive addresses; a bare 32-byte key
// (acct_vk1…) cannot, so it is refused with that reason.

import { decodeBech32, encodeBech32 } from "./address.js";
import { bytesToHex } from "./assets.js";
                                                 
import { bip32PublicKeyHex, parseBip32PublicKey } from "./bip32.js";
import { blake2b224 } from "./blake2b.js";
import { fail } from "./errors.js";
                                          
import { ok } from "./result.js";

                                                           

const PRIVATE_PREFIXES = ["acct_xsk", "acct_sk", "root_xsk", "root_sk", "xprv", "addr_xsk", "addr_sk", "stake_xsk", "stake_sk", "ed25519_sk", "ed25519e_sk"];

const invalid = (message        , reason        ) => fail("INVALID_REQUEST", message, { field: "key", reason });

/** Read an account public key in any of the formats above. */
export function parseAccountKey(input         )                                                            {
  if (typeof input !== "string") return invalid("paste an account public key (acct_xvk1…, xpub1… or 128 hex characters)", "empty");
  const text = input.trim();
  if (text === "") return invalid("paste an account public key (acct_xvk1…, xpub1… or 128 hex characters)", "empty");
  if (text.split(/\s+/).length >= 12) {
    return invalid("that looks like a recovery phrase. Never paste it anywhere — cardafin never needs it. Paste the account's public key instead.", "phrase");
  }
  const lower = text.toLowerCase();
  if (PRIVATE_PREFIXES.some((p) => lower.startsWith(`${p}1`))) {
    return invalid("that is a private key. Never paste it anywhere — cardafin never needs it. Paste the account's public key (acct_xvk1…) instead.", "private");
  }
  if (/^[0-9a-f]+$/i.test(text)) {
    if (text.length !== 128) return invalid("a hex account key is 128 characters: the public key and its chain code", "length");
    const key = parseBip32PublicKey(text);
    return key.ok ? ok({ key: key.value, format: "hex" }) : key;
  }
  const decoded = decodeBech32(text);
  if (!decoded.ok) return invalid("that is not an account key: expected acct_xvk1…, xpub1… or 128 hex characters", "format");
  const { hrp, data } = decoded.value;
  if (hrp === "acct_vk" || (hrp === "acct_xvk" && data.length === 32)) {
    return invalid("that key has no chain code, so it cannot derive addresses. Export the extended key (acct_xvk1…)", "no-chain-code");
  }
  if (hrp !== "acct_xvk" && hrp !== "xpub") {
    return invalid(`a ${hrp}1… key is not an account key: expected acct_xvk1… or xpub1…`, "prefix");
  }
  if (data.length !== 64) return invalid("an account key is 64 bytes: the public key and its chain code", "length");
  const key = parseBip32PublicKey(bytesToHex(data));
  return key.ok ? ok({ key: key.value, format: hrp }) : key;
}

/** The key as cardano-address writes it. */
export function accountKeyBech32(key                )         {
  const bytes = Uint8Array.from(Buffer.from(bip32PublicKeyHex(key), "hex"));
  const r = encodeBech32("acct_xvk", bytes);
  if (!r.ok) throw r.error;
  return r.value;
}

/**
 * A short name for a key, to tell two apart (or see one pasted twice)
 * without comparing 128 characters: the first 12 hex of its blake2b-224,
 * in threes of four.
 */
export function accountKeyFingerprint(key                )         {
  const hex = bytesToHex(blake2b224(Uint8Array.from(Buffer.from(bip32PublicKeyHex(key), "hex")))).slice(0, 12);
  return `${hex.slice(0, 4)}·${hex.slice(4, 8)}·${hex.slice(8, 12)}`;
}
