// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The wallet's engine: every method of the message API (extension/ARCHITECTURE.md
// § Message API) and the CIP-30 connector, with no browser in it. background.js
// builds one with chrome's storage, session store, fetch, alarms and windows;
// tests build one with fakes.
//
//   createService({ storage, session, fetch, clock, providerFor, tx, assets, cardafin,
//                   openWindow, closeWindow, scheduleLock, kdfIterations })
//     .handle({ method, params })      the UI's call(); resolves the value or throws { code, message }
//     .cip30(origin, method, args)     a page's CIP-30 call; throws Cip30Error
//     .windowClosed(windowId)          an approve window closed: reject its request
//     .alarm()                         the auto-lock alarm fired
//
// Unlock is not spend: unlocking only records `unlockedUntil` in the session
// store. Every signature decrypts the entropy with the password given for that
// request, signs, and wipes it (withSigner). Quotes and discovered addresses are
// public and kept in memory; quotes expire and are dropped on lock.

import { createApprovals } from './approvals.js';
import { APIErrorCode, Cip30Error, analyseTx, createCip30 } from './cip30.js';
import { encodeOutput } from '../vendor/core/tx.js';
import {
  ROLE,
  accountView,
  accountXvk,
  addressBytes,
  bech32,
  entropyToWords,
  formatPath,
  fromHex,
  networkIdOf,
  newWords,
  openSigner,
  wordsToEntropy,
} from './keyring.js';
import * as permissions from './permissions.js';
import { CODES, NETWORKS, WalletError, createStore, fail } from './storage.js';
import { ITERATIONS, changePassword, createVault, openSecret, sealSecret, unlockKey } from './vault.js';

export const GAP_LIMIT = 20;
const SESSION_KEY = 'session';
const OPEN_METHODS = new Set(['state.get', 'vault.generateMnemonic', 'vault.create', 'vault.import', 'vault.unlock', 'vault.lock', 'approvals.current', 'approvals.resolve']);
const ACTIVITY_PAGE = 20;
const MAX_DISCOVERY_INDEX = 1000;

const str = (v) => (typeof v === 'bigint' ? v.toString() : String(v ?? '0'));
const newId = (prefix) => `${prefix}-${Array.from(globalThis.crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('')}`;

function cleanName(name, fallback) {
  const text = String(name ?? '').trim().slice(0, 40);
  return text || fallback;
}

/** Any error -> what the UI receives: { code, message }, nothing more. */
export function toUiError(error) {
  if (error instanceof WalletError) return error.toJSON();
  if (error && CODES.includes(error.code)) return { code: error.code, message: String(error.message ?? '') };
  if (error?.kind && error?.info) return { code: 'REFUSED', message: String(error.info) };
  return { code: 'INVALID', message: 'Something went wrong in the wallet.' };
}

/** A provider or network failure keeps its code if it has one of ours; otherwise NETWORK. */
async function net(promise) {
  try {
    return await promise;
  } catch (error) {
    if (error instanceof WalletError || CODES.includes(error?.code)) throw error;
    throw fail('NETWORK', 'The network did not answer. Try again.');
  }
}

export function createService({
  storage,
  session,
  fetch: fetchFn = globalThis.fetch,
  clock = () => Date.now(),
  providerFor,
  tx,
  assets,
  cardafin,
  openWindow,
  closeWindow,
  scheduleLock = () => {},
  kdfIterations = ITERATIONS,
  quoteTtlMs = 10 * 60e3,
  discoveryTtlMs = 60e3,
} = {}) {
  const store = createStore(storage);
  const approvals = createApprovals({ openWindow, closeWindow });
  const quotes = new Map();
  const discovered = new Map();
  const providers = new Map();

  // --- unlock state ---------------------------------------------------------------------------

  async function unlockedUntil() {
    return Number((await session.get(SESSION_KEY))?.[SESSION_KEY]?.unlockedUntil ?? 0);
  }
  const isUnlocked = async () => (await unlockedUntil()) > clock();

  async function markUnlocked(state) {
    const until = clock() + state.settings.autoLockMinutes * 60e3;
    await session.set({ [SESSION_KEY]: { unlockedUntil: until } });
    await scheduleLock(until);
  }

  async function lock() {
    await session.set({ [SESSION_KEY]: { unlockedUntil: 0 } });
    quotes.clear();
    await scheduleLock(null);
  }

  // --- wallets, accounts, providers -------------------------------------------------------------

  const walletOf = (state, walletId) => {
    const w = state.vault?.wallets?.find((x) => x.id === walletId);
    if (!w) throw fail('NOT_FOUND', 'There is no such wallet.');
    return w;
  };

  function accountOf(state, walletId, index) {
    const wallet = walletOf(state, walletId);
    if (wallet.kind === 'watch') return { wallet, account: { index: 0, name: 'Watch-only' } };
    const account = wallet.accounts.find((a) => a.index === index);
    if (!account) throw fail('NOT_FOUND', 'There is no such account.');
    return { wallet, account };
  }

  const accountRef = (state, walletId, index) => {
    const { wallet, account } = accountOf(state, walletId, index);
    return { walletId, index: account.index, name: `${wallet.name} · ${account.name}` };
  };

  function active(state) {
    if (!state.active) throw fail('NOT_FOUND', 'There is no wallet yet.');
    return state.active;
  }

  function provider(state) {
    const key = `${state.network}|${state.settings.devServer}`;
    if (!providers.has(key)) {
      if (typeof providerFor !== 'function') throw fail('NETWORK', 'No network provider is available.');
      providers.set(key, providerFor(state.network, { fetch: fetchFn, devServer: state.settings.devServer }));
    }
    return providers.get(key);
  }

  /**
   * The account's addresses: for an HD account, its base addresses on both
   * chains (external, internal) up to GAP_LIMIT unused in a row, checked
   * against every address the provider knows with this stake part; for a
   * watch-only wallet, those addresses themselves. Cached for discoveryTtlMs.
   */
  async function discover(state, walletId, index, { fresh = false } = {}) {
    const key = `${state.network}|${walletId}|${index}`;
    const hit = discovered.get(key);
    if (!fresh && hit && hit.at + discoveryTtlMs > clock()) return hit.value;
    const { wallet } = accountOf(state, walletId, index);
    const networkId = networkIdOf(state.network);
    const p = provider(state);
    let value;
    if (wallet.kind === 'watch') {
      const { bytes } = bech32.decode(wallet.stakeAddress);
      if ((bytes[0] & 0x0f) !== networkId) throw fail('INVALID', 'This watch-only wallet is on another network.');
      const used = (await net(p.accountAddresses(wallet.stakeAddress))).map((address) => ({ address, path: null }));
      const first = used[0]?.address ?? null;
      value = { kind: 'watch', networkId, stakeAddress: wallet.stakeAddress, stakeHash: Array.from(bytes.subarray(1), (b) => b.toString(16).padStart(2, '0')).join(''), used, receive: first, change: first, unused: [], paths: [] };
    } else {
      const xvk = wallet.accounts.find((a) => a.index === index).xvk;
      const view = accountView(xvk);
      const stakeAddress = await view.rewardAddress(networkId);
      const known = new Set(await net(p.accountAddresses(stakeAddress)));
      const used = [];
      const firstUnused = {};
      for (const role of [ROLE.external, ROLE.internal]) {
        let gap = 0;
        for (let i = 0; gap < GAP_LIMIT && i < MAX_DISCOVERY_INDEX; i += 1) {
          const address = await view.baseAddress(networkId, role, i);
          if (known.has(address)) {
            used.push({ address, path: formatPath(index, role, i), role, index: i });
            gap = 0;
          } else {
            gap += 1;
            firstUnused[role] ??= address;
          }
        }
      }
      value = {
        kind: 'hd',
        networkId,
        stakeAddress,
        stakeHash: Array.from(await view.stakeHash(), (b) => b.toString(16).padStart(2, '0')).join(''),
        used,
        receive: firstUnused[ROLE.external],
        change: firstUnused[ROLE.internal],
        unused: [firstUnused[ROLE.external]],
        paths: used.map(({ role, index: i }) => ({ role, index: i })),
      };
    }
    discovered.set(key, { at: clock(), value });
    return value;
  }

  const ownAddresses = (d) => [...new Set([...d.used.map((u) => u.address), d.receive, d.change].filter(Boolean))];

  async function utxosOf(state, d) {
    const addrs = ownAddresses(d);
    if (addrs.length === 0) return [];
    return net(provider(state).utxos(addrs));
  }

  /** Decrypt, sign with fn(signer), wipe. The only place a private key exists. */
  async function withSigner(state, walletId, index, password, fn) {
    const { wallet } = accountOf(state, walletId, index);
    if (wallet.kind !== 'hd') throw fail('REFUSED', 'A watch-only wallet cannot sign.');
    const entropy = await openSecret(state.vault, password, walletId);
    let signer;
    try {
      const d = discovered.get(`${state.network}|${walletId}|${index}`)?.value;
      signer = await openSigner(entropy, index, { paths: d?.paths ?? [] });
    } finally {
      entropy.fill(0);
    }
    try {
      return await fn(signer);
    } finally {
      signer.wipe();
    }
  }

  // --- the CIP-30 side ----------------------------------------------------------------------------

  const cip30 = createCip30({
    network: async () => (await store.read()).network,
    connection: async (origin) => permissions.connection(await store.read(), origin, (await store.read()).network),
    unlocked: isUnlocked,
    async connect(origin) {
      const state = await store.read();
      const { walletId, account } = active(state);
      await approvals.request(
        { origin, kind: 'connect', network: state.network, account: accountRef(state, walletId, account), summary: {} },
        async (password) => {
          const now = await store.read();
          if (!(await isUnlocked())) {
            await unlockKey(now.vault, password);
            await markUnlocked(now);
          }
          await store.update((s) => permissions.connect(s, origin, s.network, walletId, account, clock()));
          return true;
        },
      );
    },
    async view(site) {
      const state = await store.read();
      const d = await discover(state, site.walletId, site.account);
      return {
        kind: d.kind,
        networkId: d.networkId,
        used: d.used.map((u) => u.address),
        unused: d.unused.filter(Boolean),
        change: d.change ?? d.stakeAddress,
        reward: d.stakeAddress,
        stakeHash: d.stakeHash,
        utxos: () => utxosOf(state, d),
      };
    },
    async approve(origin, site, kind, summary, onApprove) {
      const state = await store.read();
      return approvals.request({ origin, kind, network: state.network, account: accountRef(state, site.walletId, site.account), summary }, onApprove);
    },
    async withSigner(site, password, fn) {
      return withSigner(await store.read(), site.walletId, site.account, password, fn);
    },
    async summarise(txHex, view) {
      const state = await store.read();
      const own = new Map((await view.utxos()).map((u) => [`${u.txHash}#${u.outputIndex}`, u]));
      return tx.decodeForApproval(txHex, {
        ownAddresses: [...view.used, ...view.unused, view.change].filter(Boolean),
        ownStakeAddresses: [view.reward],
        ownStakeKeyHashes: [view.stakeHash],
        networkId: view.networkId,
        resolveInputs: async (refs) => refs.map((r) => own.get(`${r.txHash}#${r.outputIndex}`) ?? null),
      });
    },
    async loginUsername(origin, text) {
      const state = await store.read();
      const link = state.cardafin;
      if (!link?.server || !cardafin?.isCardafinLogin) return undefined;
      return cardafin.isCardafinLogin(origin, text, link.server, clock()) ? link.username : undefined;
    },
    async submit(txHex) {
      const state = await store.read();
      const hash = await provider(state).submit(txHex);
      discovered.clear();
      return hash;
    },
  });

  // --- the message API ----------------------------------------------------------------------------

  function quoteFor(kind, walletId, index, network, unsigned, quote, utxos) {
    const quoteId = newId('q');
    const expiresAt = Math.min(Number(quote?.expiresAt ?? Infinity), clock() + quoteTtlMs);
    quotes.set(quoteId, { kind, walletId, index, network, unsigned, utxos, expiresAt });
    return { ...quote, quoteId, kind: quote?.kind ?? kind, expiresAt };
  }

  async function submitQuote(params, kinds) {
    const q = quotes.get(params?.quoteId);
    if (!q || !kinds.includes(q.kind)) throw fail('NOT_FOUND', 'This quote is no longer valid. Review it again.');
    if (q.expiresAt <= clock()) {
      quotes.delete(params.quoteId);
      throw fail('NOT_FOUND', 'This quote has expired. Review it again.');
    }
    const state = await store.read();
    if (state.network !== q.network) throw fail('INVALID', 'The network changed since this quote.');
    const txHex = q.unsigned.txHex ?? `84${q.unsigned.bodyHex}a0f5f6`;
    const shape = analyseTx(txHex);
    if (q.unsigned.hash && shape.hash !== String(q.unsigned.hash).toLowerCase()) throw fail('INVALID', 'The transaction does not match its quote.');
    const d = await discover(state, q.walletId, q.index);
    const owners = new Map(q.utxos.map((u) => [`${u.txHash}#${u.outputIndex}`, u.address]));
    const needed = new Set([...(q.unsigned.requiredSigners ?? []), ...(q.unsigned.signers ?? [])].map((h) => String(h).toLowerCase()));
    for (const input of shape.inputs) {
      const address = owners.get(`${input.txHash}#${input.outputIndex}`);
      if (address) needed.add(Array.from(addressBytes(address).subarray(1, 29), (b) => b.toString(16).padStart(2, '0')).join(''));
    }
    for (const h of [...shape.stakeHashes, ...shape.requiredSigners]) if (h === d.stakeHash) needed.add(h);
    if (q.kind !== 'send') needed.add(d.stakeHash);

    const { witnesses, missing } = await withSigner(state, q.walletId, q.index, params.password, (signer) => signer.witness(shape.hash, [...needed]));
    if (missing.length > 0) throw fail('INVALID', 'This wallet does not hold every key this transaction needs.');
    const signed = await tx.addWitnesses(txHex, witnesses);
    const hash = await net(provider(state).submit(signed));
    quotes.delete(params.quoteId);
    discovered.clear();
    return { hash: hash ?? shape.hash };
  }

  async function newWallet(params, { requireNew }) {
    const entropy = await wordsToEntropy(params?.words);
    try {
      const xvk = await accountXvk(entropy, 0);
      let header;
      return await store.update(async (state) => {
        const hasWallets = (state.vault?.wallets?.length ?? 0) > 0;
        if (hasWallets) {
          await unlockKey(state.vault, params?.password);
          header = state.vault;
        } else {
          header = (await createVault(params?.password, { iterations: kdfIterations })).vault;
        }
        if (header.wallets.some((w) => w.kind === 'hd' && w.accounts[0]?.xvk === xvk)) throw fail('INVALID', 'This wallet is already here.');
        const secret = await sealSecret(header, params.password, entropy);
        const id = newId('w');
        const wallet = { id, name: cleanName(params?.name, requireNew ? 'Wallet' : 'Imported wallet'), kind: 'hd', secret, accounts: [{ index: 0, name: 'Account 0', xvk }] };
        state.vault = { ...header, wallets: [...header.wallets, wallet] };
        state.active = state.active && hasWallets ? state.active : { walletId: id, account: 0 };
        state._created = id;
        return state;
      });
    } finally {
      entropy.fill(0);
    }
  }

  const handlers = {
    async 'state.get'() {
      const state = await store.read();
      const wallets = state.vault?.wallets ?? [];
      const status = wallets.length === 0 ? 'new' : (await isUnlocked()) ? 'unlocked' : 'locked';
      return {
        status,
        network: state.network,
        wallets: wallets.map((w) => ({
          id: w.id,
          name: w.name,
          kind: w.kind,
          accounts: w.kind === 'watch' ? [{ index: 0, name: 'Watch-only' }] : w.accounts.map((a) => ({ index: a.index, name: a.name })),
        })),
        active: state.active,
        settings: { ...state.settings },
        cardafin: { linked: Boolean(state.cardafin?.token), username: state.cardafin?.username ?? null, server: state.cardafin?.server ?? null },
      };
    },

    async 'vault.generateMnemonic'() {
      return { words: await newWords(24) };
    },

    async 'vault.create'(params) {
      const state = await newWallet(params, { requireNew: true });
      await markUnlocked(state);
      const walletId = state._created;
      await store.update((s) => {
        delete s._created;
      });
      return { walletId };
    },

    async 'vault.import'(params) {
      const state = await newWallet(params, { requireNew: false });
      await markUnlocked(state);
      const walletId = state._created;
      await store.update((s) => {
        delete s._created;
      });
      return { walletId };
    },

    async 'vault.unlock'(params) {
      const state = await store.read();
      if (!state.vault?.wallets?.length) throw fail('NOT_FOUND', 'There is no wallet yet.');
      await unlockKey(state.vault, params?.password);
      await markUnlocked(state);
      return {};
    },

    async 'vault.lock'() {
      await lock();
      return {};
    },

    async 'vault.changePassword'(params) {
      await store.update(async (state) => {
        state.vault = await changePassword(state.vault, params?.oldPassword, params?.newPassword);
      });
      return {};
    },

    async 'vault.revealMnemonic'(params) {
      const state = await store.read();
      const entropy = await openSecret(state.vault, params?.password, params?.walletId);
      try {
        return { words: await entropyToWords(entropy) };
      } finally {
        entropy.fill(0);
      }
    },

    async 'wallets.addWatch'(params) {
      let decoded;
      try {
        decoded = bech32.decode(String(params?.stakeAddress ?? '').trim());
      } catch {
        throw fail('INVALID', 'That is not a stake address.');
      }
      const { hrp, bytes } = decoded;
      if (!['stake', 'stake_test'].includes(hrp) || bytes.length !== 29 || bytes[0] >> 4 !== 0x0e || (bytes[0] & 0x0f) !== (hrp === 'stake' ? 1 : 0)) {
        throw fail('INVALID', 'That is not a stake address.');
      }
      const stakeAddress = String(params.stakeAddress).trim().toLowerCase();
      const id = newId('w');
      await store.update((state) => {
        if (!state.vault?.kdf) throw fail('INVALID', 'Create or import a wallet first.');
        if (state.vault.wallets.some((w) => w.kind === 'watch' && w.stakeAddress === stakeAddress)) throw fail('INVALID', 'This wallet is already here.');
        state.vault.wallets.push({ id, name: cleanName(params?.name, 'Watch-only'), kind: 'watch', stakeAddress });
        state.active ??= { walletId: id, account: 0 };
      });
      return { walletId: id };
    },

    async 'wallets.rename'(params) {
      await store.update((state) => {
        walletOf(state, params?.walletId).name = cleanName(params?.name, walletOf(state, params?.walletId).name);
      });
      return {};
    },

    async 'wallets.remove'(params) {
      await store.update(async (state) => {
        walletOf(state, params?.walletId);
        await unlockKey(state.vault, params?.password);
        state.vault.wallets = state.vault.wallets.filter((w) => w.id !== params.walletId);
        permissions.revokeWallet(state, params.walletId);
        if (state.cardafin?.linkedWalletId === params.walletId) state.cardafin = null;
        if (state.active?.walletId === params.walletId) {
          const next = state.vault.wallets[0];
          state.active = next ? { walletId: next.id, account: next.kind === 'hd' ? next.accounts[0].index : 0 } : null;
        }
      });
      discovered.clear();
      quotes.clear();
      return {};
    },

    async 'accounts.add'(params) {
      let index;
      const state = await store.read();
      const wallet = walletOf(state, params?.walletId);
      if (wallet.kind !== 'hd') throw fail('REFUSED', 'A watch-only wallet has one account.');
      const entropy = await openSecret(state.vault, params?.password, wallet.id);
      let xvk;
      try {
        index = Math.max(-1, ...wallet.accounts.map((a) => a.index)) + 1;
        xvk = await accountXvk(entropy, index);
      } finally {
        entropy.fill(0);
      }
      await store.update((s) => {
        const w = walletOf(s, wallet.id);
        if (w.accounts.some((a) => a.index === index)) throw fail('INVALID', 'That account was just added.');
        w.accounts.push({ index, name: `Account ${index}`, xvk });
      });
      return { index };
    },

    async 'accounts.rename'(params) {
      await store.update((state) => {
        const { wallet, account } = accountOf(state, params?.walletId, params?.index);
        if (wallet.kind !== 'hd') throw fail('REFUSED', 'A watch-only wallet has one account.');
        account.name = cleanName(params?.name, account.name);
      });
      return {};
    },

    async 'active.set'(params) {
      await store.update((state) => {
        const { wallet, account } = accountOf(state, params?.walletId, params?.account ?? 0);
        state.active = { walletId: wallet.id, account: account.index };
      });
      return {};
    },

    async 'network.set'(params) {
      const network = params?.network;
      if (!NETWORKS.includes(network)) throw fail('INVALID', 'That is not a network this wallet knows.');
      await store.update((state) => {
        if (network === 'mainnet' && state.settings.mainnetEnabled !== true) throw fail('MAINNET_DISABLED', 'Turn on mainnet in Settings first.');
        state.network = network;
      });
      quotes.clear();
      return {};
    },

    async 'settings.set'(params) {
      await store.update((state) => {
        for (const [key, value] of Object.entries(params ?? {})) {
          if (key === 'autoLockMinutes') {
            if (!Number.isInteger(value) || value < 1 || value > 1440) throw fail('INVALID', 'Auto-lock is 1 to 1440 minutes.');
          } else if (key === 'confirm') {
            continue; // read with mainnetEnabled below
          } else if (key === 'mainnetEnabled') {
            if (typeof value !== 'boolean') throw fail('INVALID', 'mainnetEnabled is true or false.');
            // Real funds: the person must have typed the phrase, whichever page asked.
            if (value && params.confirm !== 'I UNDERSTAND') throw fail('REFUSED', 'Type I UNDERSTAND to turn on mainnet.');
            if (!value && state.network === 'mainnet') state.network = 'preview';
          } else if (key === 'currency') {
            if (value !== null && !/^[A-Za-z]{3}$/.test(String(value))) throw fail('INVALID', 'A currency is a three-letter code.');
          } else if (key === 'devServer') {
            let url;
            try {
              url = new URL(String(value));
            } catch {
              throw fail('INVALID', 'The dev server is an http(s) address.');
            }
            if (url.protocol !== 'http:' && url.protocol !== 'https:') throw fail('INVALID', 'The dev server is an http(s) address.');
            state.settings.devServer = url.origin;
            continue;
          } else {
            throw fail('INVALID', `Unknown setting ${key}.`);
          }
          state.settings[key] = key === 'currency' && value !== null ? String(value).toUpperCase() : value;
        }
      });
      const state = await store.read();
      if ('autoLockMinutes' in (params ?? {}) && (await isUnlocked())) await markUnlocked(state);
      return {};
    },

    async 'portfolio.get'() {
      const state = await store.read();
      const { walletId, account } = active(state);
      const d = await discover(state, walletId, account);
      const p = provider(state);
      const utxos = await utxosOf(state, d);
      const totals = {};
      for (const u of utxos) for (const [unit, q] of Object.entries(u.assets ?? {})) totals[unit] = (totals[unit] ?? 0n) + BigInt(q);
      const quantities = Object.fromEntries(Object.entries(totals).filter(([, q]) => q > 0n).map(([u, q]) => [u, q.toString()]));
      quantities.lovelace ??= '0';
      const list = await net(Promise.resolve(assets.describeAssets(p, quantities)));
      let locked = 0n;
      const tokenUtxos = utxos.filter((u) => Object.keys(u.assets ?? {}).some((unit) => unit !== 'lovelace'));
      if (tokenUtxos.length > 0) {
        const params = await net(Promise.resolve(p.params()));
        const perByte = BigInt(params?.coinsPerUtxoByte ?? 4310);
        for (const u of tokenUtxos) {
          const bigs = Object.fromEntries(Object.entries(u.assets).map(([k, v]) => [k, BigInt(v)]));
          const minAda = perByte * BigInt(160 + encodeOutput({ address: u.address, assets: bigs }).length);
          const have = bigs.lovelace ?? 0n;
          locked += have < minAda ? have : minAda;
        }
      }
      const total = totals.lovelace ?? 0n;
      return { assets: list, lovelace: { total: total.toString(), spendable: (total - locked).toString(), lockedWithTokens: locked.toString() } };
    },

    async 'activity.list'(params) {
      const state = await store.read();
      const { walletId, account } = active(state);
      const d = await discover(state, walletId, account);
      const p = provider(state);
      const own = new Set(ownAddresses(d));
      const summaries = await net(Promise.resolve(p.txs([...own], { before: params?.before, limit: ACTIVITY_PAGE })));
      const delta = new Map();
      const rows = summaries.map((t) => {
        const change = {};
        const add = (assetsOf, sign) => {
          for (const [unit, q] of Object.entries(assetsOf ?? {})) change[unit] = (change[unit] ?? 0n) + sign * BigInt(q);
        };
        for (const i of t.inputs ?? []) if (own.has(i.address)) add(i.assets, -1n);
        for (const o of t.outputs ?? []) if (own.has(o.address)) add(o.assets, 1n);
        for (const unit of Object.keys(change)) delta.set(unit, '1');
        const ownIn = (t.inputs ?? []).some((i) => own.has(i.address));
        const allOwn = ownIn && [...(t.inputs ?? []), ...(t.outputs ?? [])].every((x) => own.has(x.address));
        const script = [...(t.inputs ?? []), ...(t.outputs ?? [])].some((x) => !own.has(x.address) && isScriptAddress(x.address));
        const hasMint = t.mint && Object.keys(t.mint).length > 0;
        const hasStake = (t.certs && (Array.isArray(t.certs) ? t.certs.length : Object.keys(t.certs).length) > 0) || (t.withdrawals && Object.keys(t.withdrawals).length > 0);
        const kind = hasMint ? 'mint' : hasStake ? 'stake' : script ? 'contract' : allOwn ? 'self' : ownIn ? 'sent' : 'received';
        const other = ownIn ? (t.outputs ?? []).find((o) => !own.has(o.address)) : (t.inputs ?? []).find((i) => !own.has(i.address));
        return { t, change, kind, counterparty: other?.address ?? null };
      });
      const described = delta.size ? await net(Promise.resolve(assets.describeAssets(p, Object.fromEntries([...delta.keys()].map((u) => [u, '1']))))) : [];
      const meta = new Map(described.map((a) => [a.unit, a]));
      const items = rows.map(({ t, change, kind, counterparty }) => ({
        hash: t.hash,
        at: t.at,
        kind,
        deltas: Object.entries(change)
          .filter(([, q]) => q !== 0n)
          .map(([unit, q]) => ({ unit, name: meta.get(unit)?.ticker || meta.get(unit)?.name || (unit === 'lovelace' ? 'ADA' : unit.slice(56)), quantity: q.toString(), decimals: meta.get(unit)?.decimals ?? (unit === 'lovelace' ? 6 : 0) })),
        counterparty,
        fee: str(t.fee),
      }));
      const out = { items };
      if (summaries.length >= ACTIVITY_PAGE) out.next = summaries[summaries.length - 1].at; // providers page by time: `before` is the oldest `at` shown
      return out;
    },

    async 'addresses.get'() {
      const state = await store.read();
      const { walletId, account } = active(state);
      const d = await discover(state, walletId, account);
      return { receive: d.receive, change: d.change, stake: d.stakeAddress, used: d.used.map(({ address, path }) => ({ address, path })) };
    },

    async 'send.quote'(params) {
      const state = await store.read();
      const { walletId, account } = active(state);
      if (walletOf(state, walletId).kind !== 'hd') throw fail('REFUSED', 'A watch-only wallet cannot send.');
      const to = await resolveRecipient(state, String(params?.to ?? '').trim());
      const list = Array.isArray(params?.assets) ? params.assets : [];
      if (list.length === 0) throw fail('INVALID', 'Choose what to send.');
      for (const a of list) {
        if (typeof a?.unit !== 'string' || !/^\d+$/.test(String(a?.quantity ?? '')) || BigInt(a.quantity) <= 0n) throw fail('INVALID', 'Each amount is a whole number above zero.');
      }
      const d = await discover(state, walletId, account, { fresh: true });
      const utxos = await utxosOf(state, d);
      const p = provider(state);
      const built = await tx.buildSend({ provider: p, account: accountForTx(state, walletId, account, d, utxos), to, assets: list.map((a) => ({ unit: a.unit, quantity: String(a.quantity) })), params: await net(Promise.resolve(p.params())) });
      return quoteFor('send', walletId, account, state.network, built.unsigned, { ...built.quote, kind: 'send', to }, utxos);
    },

    async 'send.submit'(params) {
      return submitQuote(params, ['send']);
    },

    async 'staking.get'() {
      const state = await store.read();
      const { walletId, account } = active(state);
      const d = await discover(state, walletId, account);
      const p = provider(state);
      const info = await net(Promise.resolve(p.account(d.stakeAddress)));
      let pool = null;
      if (info?.poolId) {
        const found = await net(Promise.resolve(p.pools({ query: info.poolId })));
        pool = { ...(found.find((x) => x.id === info.poolId) ?? { id: info.poolId, ticker: '', name: '', saturation: null, margin: null, fixedCost: null, delegators: null }), current: true };
      }
      const params = info?.registered ? await net(Promise.resolve(p.params())) : null;
      return {
        registered: Boolean(info?.registered),
        pool,
        rewards: str(info?.rewards),
        deposit: info?.registered ? str(params?.keyDeposit ?? 2000000) : '0',
        earned: await earnedOf(p, d.stakeAddress, info),
        nextRewardAt: pool ? nextEpochAt(state.network, clock()) : null,
        delegatedSinceEpoch: Number.isInteger(info?.delegatedSinceEpoch) ? info.delegatedSinceEpoch : null,
      };
    },

    async 'staking.pools'(params) {
      const state = await store.read();
      const { walletId, account } = active(state);
      const d = await discover(state, walletId, account);
      const p = provider(state);
      const [list, info] = await Promise.all([net(Promise.resolve(p.pools({ query: params?.query }))), net(Promise.resolve(p.account(d.stakeAddress)))]);
      return { pools: list.map((x) => ({ ...x, current: x.id === info?.poolId })) };
    },

    async 'staking.quote'(params) {
      const state = await store.read();
      const { walletId, account } = active(state);
      if (walletOf(state, walletId).kind !== 'hd') throw fail('REFUSED', 'A watch-only wallet cannot stake.');
      const action = params?.action;
      if (!['delegate', 'stop', 'withdraw'].includes(action)) throw fail('INVALID', 'The action is delegate, stop or withdraw.');
      if (action === 'delegate' && !/^pool1[0-9a-z]+$/.test(String(params?.poolId ?? ''))) throw fail('INVALID', 'Choose a pool.');
      const d = await discover(state, walletId, account, { fresh: true });
      const utxos = await utxosOf(state, d);
      const p = provider(state);
      const info = await net(Promise.resolve(p.account(d.stakeAddress)));
      const built = await tx.buildStake({ provider: p, account: { ...accountForTx(state, walletId, account, d, utxos), ...stakeInfo(info) }, action, poolId: params?.poolId, params: await net(Promise.resolve(p.params())) });
      return quoteFor(action, walletId, account, state.network, built.unsigned, { kind: action, ...built.quote }, utxos);
    },

    async 'staking.submit'(params) {
      return submitQuote(params, ['delegate', 'stop', 'withdraw']);
    },

    async 'sites.list'() {
      return { sites: permissions.list(await store.read()) };
    },

    async 'sites.revoke'(params) {
      await store.update((state) => permissions.revoke(state, String(params?.origin ?? '')));
      return {};
    },

    async 'approvals.current'(params) {
      return approvals.current(params?.id);
    },

    async 'approvals.resolve'(params) {
      return approvals.resolve(params?.id, { approve: params?.approve === true, password: params?.password });
    },

    async 'addressBook.list'() {
      return { entries: (await store.read()).addressBook.map((e) => ({ ...e })) };
    },

    async 'addressBook.add'(params) {
      const name = cleanName(params?.name, '');
      const address = String(params?.address ?? '').trim();
      if (!name) throw fail('INVALID', 'Give the entry a name.');
      if (!isPayee(address)) throw fail('INVALID', 'That is not an address, @username or email.');
      const id = newId('b');
      await store.update((state) => {
        state.addressBook.push({ id, name, address });
      });
      return { id };
    },

    async 'addressBook.remove'(params) {
      await store.update((state) => {
        state.addressBook = state.addressBook.filter((e) => e.id !== params?.id);
      });
      return {};
    },

    async 'cardafin.link'(params) {
      const state = await store.read();
      const { walletId, account } = active(state);
      const { wallet } = accountOf(state, walletId, account);
      if (wallet.kind !== 'hd') throw fail('REFUSED', 'A watch-only wallet cannot sign in.');
      const server = params?.server ?? state.cardafin?.server;
      if (!server) throw fail('INVALID', 'Enter the cardafin address.');
      await unlockKey(state.vault, params?.password); // a wrong password fails before the network
      const view = accountView(wallet.accounts.find((a) => a.index === account).xvk);
      const stakeAddress = await view.rewardAddress(networkIdOf(state.network));
      const result = await cardafin.link({
        server,
        fetch: fetchFn,
        stakeAddress,
        signData: (addressHex, payloadHex) => withSigner(state, walletId, account, params.password, (signer) => signer.signData(fromHex(addressHex), payloadHex)),
      });
      await store.update((s) => {
        s.cardafin = { server: new URL(server).origin, token: result.token, username: result.username, linkedWalletId: walletId, linkedAccount: account, notificationsCursor: null };
      });
      return { username: result.username };
    },

    async 'cardafin.unlink'() {
      const state = await store.read();
      const link = state.cardafin;
      if (link?.token && cardafin?.unlink) await cardafin.unlink({ server: link.server, token: link.token, fetch: fetchFn }).catch(() => {});
      await store.update((s) => {
        s.cardafin = s.cardafin ? { server: s.cardafin.server, token: null, username: null, linkedWalletId: null, linkedAccount: null, notificationsCursor: null } : null;
      });
      return {};
    },

    async 'cardafin.profile'() {
      const link = linked(await store.read());
      return cardafin.profile({ server: link.server, token: link.token, fetch: fetchFn });
    },

    async 'cardafin.notifications'() {
      const link = linked(await store.read());
      const out = await cardafin.notifications({ server: link.server, token: link.token, fetch: fetchFn, since: link.notificationsCursor ?? undefined });
      if (out?.cursor !== undefined && out.cursor !== link.notificationsCursor) {
        await store.update((s) => {
          if (s.cardafin?.token === link.token) s.cardafin.notificationsCursor = out.cursor;
        });
      }
      return { ...out, items: out?.items ?? [] };
    },
  };

  function linked(state) {
    if (!state.cardafin?.token) throw fail('NOT_FOUND', 'This wallet is not linked to cardafin.');
    return state.cardafin;
  }

  function accountForTx(state, walletId, index, d, utxos) {
    return {
      walletId,
      index,
      network: state.network,
      networkId: d.networkId,
      stakeAddress: d.stakeAddress,
      stakeKeyHash: d.stakeHash,
      stakeKeyHashHex: d.stakeHash,
      addresses: ownAddresses(d),
      used: d.used.map(({ address, path }) => ({ address, path })),
      receiveAddress: d.receive,
      changeAddress: d.change,
      utxos,
    };
  }

  function stakeInfo(info) {
    return { registered: Boolean(info?.registered), poolId: info?.poolId ?? null, rewards: info?.rewards ?? 0n, deposit: info?.deposit, drep: info?.drep ?? null };
  }

  async function resolveRecipient(state, to) {
    if (!to) throw fail('INVALID', 'Enter who to send to.');
    if (to.startsWith('@') || /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) {
      const link = linked(state);
      const payee = await cardafin.resolvePayee({ server: link.server, token: link.token, fetch: fetchFn, to });
      checkAddress(state, payee.address);
      return { display: payee.display ?? to, address: payee.address, via: 'cardafin' };
    }
    if (to.startsWith('$')) throw fail('INVALID', 'Handles are not supported yet.');
    checkAddress(state, to);
    return { display: to, address: to, via: 'address' };
  }

  function checkAddress(state, address) {
    let decoded;
    try {
      decoded = bech32.decode(address);
    } catch {
      throw fail('INVALID', 'That is not a Cardano address.');
    }
    const mainnet = state.network === 'mainnet';
    if (decoded.hrp !== (mainnet ? 'addr' : 'addr_test') || (decoded.bytes[0] & 0x0f) !== (mainnet ? 1 : 0)) {
      throw fail('INVALID', `That address is not for ${state.network}.`);
    }
  }

  return {
    approvals,

    /** A UI call. Resolves the value; throws a WalletError. */
    async handle({ method, params } = {}) {
      const fn = Object.hasOwn(handlers, method) ? handlers[method] : undefined;
      if (!fn) throw fail('NOT_FOUND', `Unknown method ${String(method).slice(0, 40)}.`);
      if (!OPEN_METHODS.has(method)) {
        if (!(await isUnlocked())) {
          quotes.clear();
          throw fail('LOCKED', 'The wallet is locked.');
        }
      }
      return fn(params ?? {});
    },

    /** A page's CIP-30 call, from `origin` as Chrome reported it. */
    async cip30(origin, method, args) {
      const o = permissions.normaliseOrigin(origin);
      if (!o) throw new Cip30Error('APIError', APIErrorCode.Refused, 'this page cannot use the wallet');
      return cip30.handle(o, method, args);
    },

    windowClosed(windowId) {
      approvals.windowClosed(windowId);
    },

    /** The auto-lock alarm: lock if the time has come (a later unlock may have moved it). */
    async alarm() {
      if (!(await isUnlocked())) await lock();
    },

    isUnlocked,
  };
}

// Epoch schedules (Shelley era): a known epoch start and the epoch length, in seconds.
// Rewards are paid at each epoch boundary. The dev network has no schedule.
const EPOCHS = {
  mainnet: { start: 1596059091, length: 432000 }, // epoch 208
  preprod: { start: 1655769600, length: 432000 }, // epoch 4
  preview: { start: 1666656000, length: 86400 }, // epoch 0
};

/** When the next epoch starts (ms), or null where it is not known. */
export function nextEpochAt(network, now) {
  const e = EPOCHS[network];
  if (!e) return null;
  const t = Math.floor(now / 1000);
  const done = Math.floor((t - e.start) / e.length) + 1;
  return (e.start + done * e.length) * 1000;
}

/** Total rewards earned: the provider's figure, or the sum of its reward history; null if it cannot tell. */
async function earnedOf(p, stakeAddress, info) {
  if (info?.earned !== undefined && info?.earned !== null) return str(info.earned);
  if (typeof p.rewardHistory !== 'function') return null;
  try {
    const rows = await p.rewardHistory(stakeAddress);
    return rows.reduce((n, r) => n + BigInt(r.amount ?? 0), 0n).toString();
  } catch {
    return null;
  }
}

function isScriptAddress(address) {
  try {
    const type = addressBytes(address)[0] >> 4;
    return type === 1 || type === 2 || type === 3 || type === 5 || type === 7;
  } catch {
    return false;
  }
}

function isPayee(text) {
  if (/^@[a-z0-9_.-]{1,40}$/i.test(text)) return true;
  if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(text)) return true;
  try {
    const { hrp } = bech32.decode(text);
    return hrp === 'addr' || hrp === 'addr_test';
  } catch {
    return false;
  }
}
