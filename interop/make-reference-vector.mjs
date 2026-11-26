// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Writes src/capabilities/identity/fixtures.ts: one login signed by Emurgo's
// cardano-message-signing, so the offline suite (`npm test`, no
// node_modules) checks the verifier against a real wallet library's bytes.
//
// The private key is generated here, used once and dropped. Only public
// material is written: the challenge, the DataSignature, the public key and
// the address it must resolve to.
//
//   node --experimental-strip-types interop/make-reference-vector.mjs
//
// Rerun it only if the challenge message format changes.

import { writeFileSync } from 'node:fs';

import * as CML from '@lucid-evolution/cml';
import { signData } from '@lucid-evolution/sign_data';

import { composeMessage } from '../src/capabilities/identity/message.ts';

const issuedAt = Date.parse('2026-11-20T12:00:00.000Z');
const challenge = {
  nonce: '0123456789abcdef'.repeat(4),
  domain: 'cardafin.example.com',
  network: 'Preview',
  purpose: 'login',
  issuedAt,
  expiresAt: issuedAt + 5 * 60 * 1000,
};

const key = CML.PrivateKey.generate_ed25519();
const address = CML.RewardAddress.new(0, CML.Credential.new_pub_key(key.to_public().hash())).to_address();
const signature = signData(address.to_hex(), Buffer.from(composeMessage(challenge)).toString('hex'), key.to_bech32());
const publicKeyHex = Buffer.from(key.to_public().to_raw_bytes()).toString('hex');

const source = `// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// A login signed by Emurgo's cardano-message-signing (via
// @lucid-evolution/sign_data ${'0.2.2'}), the library browser wallets use.
// Written by interop/make-reference-vector.mjs; do not edit by hand.
//
// The private key that made it was generated for this one signature and
// discarded, so the stake address below is a testnet address nobody can
// sign for again and that has never held anything. Only public material is here.

import type { Challenge } from "../../ports/challenges.ts";
import type { DataSignature } from "../../ports/identity.ts";

export type ReferenceLogin = {
  challenge: Challenge;
  signature: DataSignature;
  publicKeyHex: string;
  expectedRewardAddress: string;
};

export const EMURGO_REFERENCE_LOGIN: ReferenceLogin = ${JSON.stringify(
  { challenge, signature, publicKeyHex, expectedRewardAddress: address.to_bech32() },
  null,
  2,
).replace(/"(\w+)":/g, '$1:')};
`;

writeFileSync(new URL('../src/capabilities/identity/fixtures.ts', import.meta.url), source);
process.stdout.write(`wrote src/capabilities/identity/fixtures.ts for ${address.to_bech32()}\n`);
