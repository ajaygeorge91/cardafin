#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Put test wallets on a profile of the running dev console, the way a person
// would — through the public API, nothing written to the database directly:
//
//   1. sign in by email (the code is read from the console's test inbox),
//   2. for each wallet, sign a "link" message with its stake key,
//   3. and share every account key it uses (as "+ Add a wallet" does).
//
//   npm run testnet:link -- --email you@example.com --wallets grace,heidi,ivan
//   node scripts/link-test-wallets.mjs --email you@example.com --wallets judy --base http://localhost:8787
//
// Development only: it needs /dev/inbox, which only `npm run console` serves.

import process from 'node:process';

import { mnemonicToEntropy } from '../test-wallet/lib/bip39.js';
import { createHdWallet } from '../test-wallet/lib/cip30.js';
import { hdAccount } from '../test-wallet/lib/hd.js';
import { TEST_WALLETS } from '../test-wallet/fixtures/test-wallets.js';

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const base = arg('base', 'http://localhost:8787').replace(/\/$/, '');
const email = arg('email');
const ids = String(arg('wallets', '')).split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
if (!email || ids.length === 0) {
  process.stderr.write('usage: node scripts/link-test-wallets.mjs --email you@example.com --wallets grace,heidi,ivan [--base http://localhost:8787]\n');
  process.exit(2);
}
const unknown = ids.filter((id) => !TEST_WALLETS.some((w) => w.id === id));
if (unknown.length) {
  process.stderr.write(`no test wallet ${unknown.join(', ')}: pick from ${TEST_WALLETS.map((w) => w.id).join(', ')}\n`);
  process.exit(2);
}

let cookie = '';
async function call(path, body) {
  const res = await fetch(`${base}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(cookie ? { cookie } : {}), origin: base },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const set = res.headers.getSetCookie?.() ?? [];
  for (const c of set) if (c.startsWith('cardafin_session=')) cookie = c.split(';')[0];
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${path}: ${data.error?.code ?? res.status} ${data.error?.message ?? ''}`);
  return data;
}

const hex = (text) => Buffer.from(text, 'utf8').toString('hex');
const domain = new URL(base).host;

// 1. Sign in by email.
const before = new Set(((await call('/dev/inbox')).messages ?? []).map((m) => m.id ?? JSON.stringify(m)));
await call('/v1/sessions/email/start', { email });
const messages = (await call('/dev/inbox')).messages ?? [];
const mail = messages.find((m) => !before.has(m.id ?? JSON.stringify(m)) && String(m.to).toLowerCase() === email.toLowerCase());
// "Your cardafin sign-in code is 261 282." — six digits, maybe spaced.
const code = mail && String(mail.text ?? mail.subject).match(/(\d{3}) ?(\d{3})/)?.slice(1).join('');
if (!code) throw new Error('no sign-in code arrived in the test inbox');
await call('/v1/sessions/email/verify', { email, code });
const me = await call('/v1/profiles/me');
process.stdout.write(`signed in as ${me.username ? `@${me.username}` : email}\n`);

// 2 and 3. Each wallet: link its first account, share every account key it uses.
for (const id of ids) {
  const fixture = TEST_WALLETS.find((w) => w.id === id);
  const entropy = await mnemonicToEntropy(fixture.mnemonic);
  const wallet = await createHdWallet(entropy, 0, 0);
  const challenge = await call('/v1/identity/challenge', { domain, purpose: 'link' });
  const signature = await wallet.signData(wallet.rewardAddressHex, hex(challenge.message));
  await call('/v1/sessions/link/wallet', { nonce: challenge.nonce, domain, signature, label: 'Cardafin Web Wallet' });
  const accounts = [];
  for (let index = 0; index < Math.max(1, fixture.accounts); index += 1) {
    accounts.push({ index, publicKeyHex: (await hdAccount(entropy, index)).publicKeyHex });
  }
  await call('/v1/accounts/wallets/connect', { rewardAddress: wallet.rewardAddress, walletName: fixture.name, walletApp: 'Cardafin Web Wallet', accounts });
  process.stdout.write(`${fixture.name}: linked ${wallet.rewardAddress}, ${accounts.length} account key${accounts.length === 1 ? '' : 's'} shared\n`);
}

process.stdout.write('the profile now has:\n');
const overview = await call('/v1/accounts/wallets');
for (const w of overview.wallets ?? []) {
  const ada = (Number(BigInt(w.portfolio?.lovelace ?? 0) / 10_000n) / 100).toLocaleString('en-US', { minimumFractionDigits: 2 });
  process.stdout.write(`  ${w.name}: ${w.stakeAccounts.length} account${w.stakeAccounts.length === 1 ? '' : 's'}, ${ada} ₳\n`);
}
