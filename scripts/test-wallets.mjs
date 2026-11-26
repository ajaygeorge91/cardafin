#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The test wallets, in two files that must agree:
//
//   test-wallet/fixtures/test-wallets.js   names and recovery phrases — the
//                                          extension loads these; the phrases
//                                          never leave test-wallet/
//   src/adapters/testnet/test-wallets.ts   the same wallets, public parts only:
//                                          each account's public key and stake
//                                          address, for seeding the test network
//
//   node scripts/test-wallets.mjs           keep the phrases, rewrite the public file
//   node scripts/test-wallets.mjs --new     new phrases for any wallet without one
//
// The phrases are throwaway: generated for this test setup, never funded on
// any real network. test-wallet/test/fixtures.test.mjs checks the two files
// still agree.

import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { generateMnemonic, mnemonicToEntropy } from "../test-wallet/lib/bip39.js";
import { createHdWallet } from "../test-wallet/lib/cip30.js";

const WALLETS = [
  { id: "alice", name: "Alice", color: "#72bbec", accounts: 2, description: "Everyday wallet: two stake accounts, both delegated, ADA and a few tokens on receive and change addresses." },
  { id: "bob", name: "Bob", color: "#6fd3a2", accounts: 1, description: "NFT collector: twenty NFTs on twenty addresses, and one hidden at address 57." },
  { id: "carol", name: "Carol", color: "#efb38c", accounts: 1, description: "Enterprise addresses: funds with no stake part, one hidden at enterprise index 33." },
  { id: "dave", name: "Dave", color: "#c6a4f2", accounts: 1, description: "Brand new: nothing on chain yet." },
  { id: "erin", name: "Erin", color: "#f08a9c", accounts: 4, description: "Four stake accounts in four pools, and the gap-limit edge cases: gaps of 19 and 20, a used-then-emptied address." },
  { id: "frank", name: "Frank", color: "#e6d27a", accounts: 1, description: "Hides funds deep: receive addresses 50 and 99, change 75, enterprise 99." },
  { id: "grace", name: "Grace", color: "#9fd8ff", accounts: 2, description: "Freelancer: paid by several people in ada and DRIP over two weeks; pays rent weekly; savings in account 1." },
  { id: "heidi", name: "Heidi", color: "#ff9fc6", accounts: 1, description: "Café: many small payments coming in, a daily float, a weekly sweep to the supplier." },
  { id: "ivan", name: "Ivan", color: "#b6e37a", accounts: 1, description: "Token trader: minted his own IVN token, trades DRIP, PLOT and IVN with the others." },
  { id: "judy", name: "Judy", color: "#d0b3ff", accounts: 2, description: "Saver: a cold wallet that only receives, on enterprise addresses, once a week." },
];

const FIXTURE = new URL("../test-wallet/fixtures/test-wallets.js", import.meta.url);
const PUBLIC = new URL("../src/adapters/testnet/test-wallets.ts", import.meta.url);

let existing = [];
try {
  existing = (await import(pathToFileURL(FIXTURE.pathname).href)).TEST_WALLETS;
} catch {
  existing = [];
}
const renew = process.argv.includes("--new");

const wallets = [];
for (const w of WALLETS) {
  const known = existing.find((e) => e.id === w.id)?.mnemonic;
  if (!known && !renew) throw new Error(`${w.id} has no recovery phrase yet; run with --new`);
  wallets.push({ ...w, mnemonic: known ?? (await generateMnemonic(24)) });
}

writeFileSync(FIXTURE, `// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// TEST WALLETS — THROWAWAY. These recovery phrases were generated for
// cardafin's test setup and have never held funds on any real network. Never
// send real ADA to them. Written by scripts/test-wallets.mjs.

export const TEST_WALLETS = ${JSON.stringify(wallets, null, 2)};
`);

const publicWallets = [];
for (const w of wallets) {
  const entropy = await mnemonicToEntropy(w.mnemonic);
  const accounts = [];
  for (let index = 0; index < 4; index += 1) {
    const hd = await createHdWallet(entropy, index, 0);
    accounts.push({ index, accountPublicKeyHex: hd.accountPublicKeyHex, rewardAddress: hd.rewardAddress });
  }
  publicWallets.push({ id: w.id, name: w.name, color: w.color, description: w.description, accountsInUse: w.accounts, accounts });
}

writeFileSync(PUBLIC, `// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The test wallets' public side: for each, accounts 0–3 with the account
// public key (CIP-1852 m/1852'/1815'/a', public key ‖ chain code) and the
// testnet stake address. No recovery phrase and no private key: those stay
// in test-wallet/. Written by scripts/test-wallets.mjs; do not edit by hand.

export type TestWalletAccount = { index: number; accountPublicKeyHex: string; rewardAddress: string };

export type TestWallet = {
  id: string;
  name: string;
  color: string;
  description: string;
  /** How many accounts the wallet uses; the rest are derivable but empty. */
  accountsInUse: number;
  accounts: readonly TestWalletAccount[];
};

export const TEST_WALLETS: readonly TestWallet[] = ${JSON.stringify(publicWallets, null, 2)};
`);
process.stdout.write(`wrote ${wallets.length} test wallets\n`);
