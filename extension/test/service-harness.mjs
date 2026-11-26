// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// A service with fakes around it, for service.test.mjs and cip30.test.mjs:
// a provider with chosen addresses and UTxOs, a tx module that builds a real
// body with the vendored core, assets and cardafin fakes, an approval window
// that is a list, a clock that moves when told. Offline.

import { createPublicKey, verify } from 'node:crypto';

import { TEST_WALLETS } from '../../test-wallet/fixtures/test-wallets.js';
import { encodeTxBody, txHash } from '../vendor/core/tx.js';
import { isCardafinLogin } from '../lib/cardafin.js';
import { ROLE, accountView, accountXvk, fromHex, toHex, wordsToEntropy } from '../lib/keyring.js';
import { createService } from '../lib/service.js';
import { memoryArea } from '../lib/storage.js';

export const ALICE = TEST_WALLETS.find((w) => w.id === 'alice').mnemonic.split(' ');
export const BOB = TEST_WALLETS.find((w) => w.id === 'bob').mnemonic.split(' ');
export const PASSWORD = 'correct horse battery';
export const POLICY = 'aa'.repeat(28);
export const TOKEN = `${POLICY}${toHex(new TextEncoder().encode('DRIP'))}`;

export function ed25519Verify(vkeyHex, messageBytes, signatureHex) {
  const spki = Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(vkeyHex, 'hex')]);
  return verify(null, messageBytes, createPublicKey({ key: spki, format: 'der', type: 'spki' }), Buffer.from(signatureHex, 'hex'));
}

/** Alice's account 0 on testnet: addresses at known paths. */
export async function aliceAccount(index = 0) {
  const xvk = await accountXvk(await wordsToEntropy(ALICE), index);
  const view = accountView(xvk);
  return {
    xvk,
    view,
    stake: await view.rewardAddress(0),
    stakeHash: toHex(await view.stakeHash()),
    ext: (i) => view.baseAddress(0, ROLE.external, i),
    int: (i) => view.baseAddress(0, ROLE.internal, i),
  };
}

export function fakeProvider({ used = {}, utxos = [], account = { registered: true, poolId: 'pool1abc', rewards: 5000000n } } = {}) {
  const calls = { submit: [], utxos: [], accountAddresses: [] };
  return {
    calls,
    network: 'preview',
    networkId: 0,
    async tip() {
      return { slot: 1000, epoch: 1, time: Date.UTC(2026, 10, 25) };
    },
    async params() {
      return { minFeeA: 44, minFeeB: 155381, coinsPerUtxoByte: 4310, maxTxSize: 16384, keyDeposit: 2000000, poolDeposit: 500000000 };
    },
    async accountAddresses(stake) {
      calls.accountAddresses.push(stake);
      return used[stake] ?? [];
    },
    async utxos(addresses) {
      calls.utxos.push(addresses);
      return utxos.filter((u) => addresses.includes(u.address));
    },
    async account() {
      return account;
    },
    async txs() {
      return [];
    },
    async assets() {
      return {};
    },
    async pools() {
      return [{ id: 'pool1abc', ticker: 'ABC', name: 'A Pool', saturation: 0.1, margin: 0.01, fixedCost: '340000000', delegators: 3 }];
    },
    async submit(cborHex) {
      calls.submit.push(cborHex);
      return 'ff'.repeat(32);
    },
  };
}

/** A tx module whose bodies are real (vendored core), spending the first UTxO it is given. */
export function fakeTx() {
  const calls = { addWitnesses: [] };
  const build = (account, outputs, extra = {}) => {
    const u = account.utxos[0];
    if (!u) throw Object.assign(new Error('Not enough funds.'), { code: 'INSUFFICIENT_FUNDS' });
    const body = { inputs: [{ txHash: u.txHash, outputIndex: u.outputIndex }], outputs, fee: 170000n, requiredSigners: extra.requiredSigners ?? [] };
    const bytes = encodeTxBody(body);
    return { quote: { fee: '170000', deposit: '0', leaving: [], minAdaAdded: '0', expiresAt: Date.now() + 3600e3 }, unsigned: { bodyHex: toHex(bytes), hash: txHash(bytes) } };
  };
  return {
    calls,
    async buildSend({ account, to, assets }) {
      return build(account, [{ address: to?.address ?? to, assets: { lovelace: BigInt(assets.find((a) => a.unit === 'lovelace')?.quantity ?? 2000000) } }]);
    },
    async buildStake({ account }) {
      return build(account, [{ address: account.changeAddress, assets: { lovelace: 1000000n } }], { requiredSigners: [account.stakeKeyHash] });
    },
    async decodeForApproval(txHex) {
      return { leaving: [{ unit: 'lovelace', name: 'ADA', quantity: '2000000', decimals: 6 }], receiving: [], fee: '170000', to: [], raw: txHex };
    },
    async addWitnesses(txHex, witnesses) {
      calls.addWitnesses.push({ txHex, witnesses });
      return `${txHex}:signed`;
    },
  };
}

export const fakeAssets = {
  async describeAssets(provider, quantities) {
    return Object.entries(quantities).map(([unit, quantity]) => ({
      unit,
      policyId: unit === 'lovelace' ? '' : unit.slice(0, 56),
      assetNameHex: unit === 'lovelace' ? '' : unit.slice(56),
      name: unit === 'lovelace' ? 'ADA' : 'DRIP',
      ticker: unit === 'lovelace' ? 'ADA' : 'DRIP',
      decimals: unit === 'lovelace' ? 6 : 0,
      quantity: String(quantity),
      fingerprint: '',
      isNft: false,
      image: null,
    }));
  },
};

export function fakeCardafin() {
  const calls = [];
  return {
    calls,
    isCardafinLogin,
    async link({ server, stakeAddress, signData }) {
      calls.push({ server, stakeAddress });
      const hex = stakeAddress.startsWith('stake') ? null : stakeAddress;
      const signed = await signData(hex ?? (await import('../lib/cardafin.js')).stakeAddressHex(stakeAddress), toHex(new TextEncoder().encode('hello')));
      calls.push({ signed });
      return { token: 'tok-123', username: 'alice' };
    },
    async profile() {
      return { username: 'alice', displayName: 'Alice', avatarInitial: 'A' };
    },
    async notifications({ since }) {
      calls.push({ since });
      return { items: [{ id: 'n1', kind: 'payment', text: 'hi', at: 1, href: '/' }], cursor: 'c2', waiting: [] };
    },
    async resolvePayee({ to }) {
      return { display: to, address: this.payeeAddress, via: 'cardafin' };
    },
    async unlink() {
      return { signedOut: true };
    },
  };
}

/** A whole service around fakes. `ui(method, params)` calls the message API. */
export async function harness({ provider = fakeProvider(), tx = fakeTx(), cardafin = fakeCardafin(), start = Date.UTC(2026, 10, 25) } = {}) {
  let now = start;
  const storage = memoryArea();
  const session = memoryArea();
  const windows = [];
  const closed = [];
  const alarms = [];
  let nextWindow = 100;
  const service = createService({
    storage,
    session,
    fetch: async () => {
      throw new Error('no network in tests');
    },
    clock: () => now,
    providerFor: () => provider,
    tx,
    assets: fakeAssets,
    cardafin,
    kdfIterations: 1000,
    openWindow: async (id) => {
      const windowId = nextWindow++;
      windows.push({ id, windowId });
      return windowId;
    },
    closeWindow: async (windowId) => {
      closed.push(windowId);
    },
    scheduleLock: (when) => {
      alarms.push(when);
    },
  });
  const h = {
    service,
    storage,
    session,
    provider,
    tx,
    cardafin,
    windows,
    closed,
    alarms,
    ui: (method, params) => service.handle({ method, params }),
    advance: (ms) => {
      now += ms;
    },
    now: () => now,
    /** Wait until an approval window is open, and return its request id. */
    async nextApproval(count = windows.length + 1) {
      for (let i = 0; i < 200 && windows.length < count; i += 1) await new Promise((r) => setTimeout(r, 5));
      if (windows.length < count) throw new Error('no approval window opened');
      return windows[count - 1];
    },
  };
  return h;
}

/** A harness with Alice imported and unlocked, her account 0 with funds on two addresses. */
export async function aliceHarness(options = {}) {
  const a = await aliceAccount(0);
  const e0 = await a.ext(0);
  const e3 = await a.ext(3);
  const i0 = await a.int(0);
  const utxos = [
    { txHash: '11'.repeat(32), outputIndex: 0, address: e0, assets: { lovelace: 10000000n } },
    { txHash: '22'.repeat(32), outputIndex: 1, address: e3, assets: { lovelace: 3000000n, [TOKEN]: 50n } },
    { txHash: '33'.repeat(32), outputIndex: 0, address: i0, assets: { lovelace: 7000000n } },
  ];
  const provider = options.provider ?? fakeProvider({ used: { [a.stake]: [e0, e3, i0] }, utxos });
  const h = await harness({ ...options, provider });
  const { walletId } = await h.ui('vault.import', { password: PASSWORD, words: ALICE, name: 'Alice' });
  return { ...h, alice: a, walletId, addrs: { e0, e3, i0 }, utxos };
}

export { fromHex, toHex };
