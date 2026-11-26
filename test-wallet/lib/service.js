// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The wallet's decisions, with no browser in them: which wallets it holds,
// which one (and which account) is active, who is connected, what needs the
// person's approval, and which CIP-30 error a page gets back.
// `background.js` wires this to chrome.* and nothing more, so every rule
// here is tested in Node (test/service.test.mjs).
//
// Two doors, never mixed up:
//   * page(origin, method, params) — what a web page may call: CIP-30 only.
//   * wallet(method, params)       — what the wallet's own pages may call.
// The background decides which door a message came through from its
// sender, not from anything the message says about itself.
//
// Wallets are of two kinds: a recovery phrase (HD, CIP-1852 accounts 0, 1, …)
// or a single pasted key. The ten test wallets are phrases, loaded from
// fixtures/test-wallets.js.

import { blake2b224 } from './blake2b.js';
import { encode as encodeBech32 } from './bech32.js';
import { fromHex, toHex } from './bytes.js';
import { DataSignError, createHdWallet, createWallet, describePayload } from './cip30.js';
import { mnemonicToEntropy, generateMnemonic } from './bip39.js';
import { deserialiseKey, identifySecret, publicKeyOf, serialiseKey } from './keys.js';
import { TEST_WALLETS } from '../fixtures/test-wallets.js';
import { encode as encodeCbor } from './cbor.js';
import { signExtended } from './ed25519.js';
import { addressOf } from './cip30.js';
import { readTx } from './tx.js';

/** CIP-30 TxSignError codes. */
export const TxSignErrorCode = { ProofGeneration: 1, UserDeclined: 2 };

export const WALLET_NAME = 'Cardafin Web Wallet';

/** CIP-30 APIError codes. */
export const APIErrorCode = { InvalidRequest: -1, InternalError: -2, Refused: -3, AccountChange: -4 };

const ACTIVITY_LIMIT = 20;

export class APIError extends Error {
  constructor(code, info) {
    super(info);
    this.code = code;
    this.info = info;
  }
}

/** What a page receives: CIP-30 errors are plain { code, info } objects. */
export function toWireError(error) {
  if (error instanceof APIError || error instanceof DataSignError || (error && typeof error.code === 'number')) {
    return { code: error.code, info: error.info ?? error.message };
  }
  return { code: APIErrorCode.InternalError, info: String(error?.message ?? error) };
}

const DEFAULT_STATE = { wallets: [], activeWalletId: null, networkId: 0, approvedOrigins: [], keyGrants: [], activity: [] };

/** CIP-104, "Account Public Key Export": a site asks for it with enable({ extensions: [{ cip: 104 }] }). */
export const ACCOUNT_KEY_CIP = 104;

/** A grant lets one site read the account keys of one wallet without asking again. */
const grantOf = (origin, walletId) => `${walletId} ${origin}`;

/** What a person's answer in the approval window says: yes or no, and for a connection, whether keys go too. */
function decisionOf(answer) {
  if (answer && typeof answer === 'object') return { approved: Boolean(answer.approved), shareKeys: Boolean(answer.shareKeys) };
  return { approved: Boolean(answer), shareKeys: false };
}

/** A stable colour for a wallet, from its name. */
function colorFor(text) {
  const palette = ['#72bbec', '#6fd3a2', '#efb38c', '#c6a4f2', '#f08a9c', '#e6d27a'];
  let h = 0;
  for (const c of String(text)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return palette[h % palette.length];
}

function randomId(prefix) {
  return `${prefix}-${toHex(globalThis.crypto.getRandomValues(new Uint8Array(5)))}`;
}

/** What an HD wallet entry derives from: phrase entropy, a root key, or one account's key. */
function sourceOf(entry) {
  const split = (hex) => { const b = fromHex(hex); return { kL: b.slice(0, 32), kR: b.slice(32, 64), chainCode: b.slice(64, 96) }; };
  if (entry.entropyHex) return fromHex(entry.entropyHex);
  if (entry.rootHex) return { master: split(entry.rootHex) };
  if (entry.accountXprvHex) return { account: split(entry.accountXprvHex), index: entry.accountOnly ?? 0 };
  throw new Error('this wallet has no secret stored');
}

/** The stake key hash of one account, kept so the wallet list is cheap to show. */
async function accountEntry(source, index) {
  const hd = await createHdWallet(source, index, 0);
  return { index, stakeKeyHashHex: hd.keyHashHex };
}

/** The accounts a recovery-phrase wallet would share: the ones it uses, then the next one, as a wallet discovering accounts would. */
function accountList(entry, networkId) {
  const used = (entry.accounts ?? []).map((a) => ({ index: a.index, rewardAddress: rewardAddressOf(a.stakeKeyHashHex, networkId) }));
  const next = Math.max(-1, ...used.map((a) => a.index)) + 1;
  return [...used, { index: next, rewardAddress: null, next: true }];
}

function rewardAddressOf(stakeKeyHashHex, networkId) {
  const bytes = new Uint8Array(29);
  bytes[0] = 0xe0 | networkId;
  bytes.set(fromHex(stakeKeyHashHex), 1);
  return encodeBech32(networkId === 1 ? 'stake' : 'stake_test', bytes);
}

/**
 * @param storage  { get(): Promise<object>, set(patch): Promise<void> }
 * @param askUser  (request) => Promise<boolean> — shows the approval window;
 *                 resolves false if the person rejects or closes it.
 */
export function createWalletService({ storage, askUser, now = () => Date.now() }) {
  /** CIP-30 wallets are a little expensive to build (PBKDF2, derivation): keep them. */
  const built = new Map();

  async function state() {
    const s = { ...DEFAULT_STATE, ...(await storage.get()) };
    // Before there were several wallets there was one `key`: carry it over.
    if (s.key && s.wallets.length === 0) {
      const wallet = { id: 'imported-key', name: 'Imported key', kind: 'key', key: s.key, color: '#9fb9d3' };
      await storage.set({ wallets: [wallet], activeWalletId: wallet.id, key: null });
      return { ...s, wallets: [wallet], activeWalletId: wallet.id, key: null };
    }
    return s;
  }

  function activeOf(s) {
    return s.wallets.find((w) => w.id === s.activeWalletId) ?? null;
  }

  async function walletFor(entry, networkId) {
    const account = entry.kind === 'hd' ? entry.activeAccount ?? 0 : 0;
    const id = `${entry.id}:${account}:${networkId}`;
    if (!built.has(id)) {
      built.set(id, entry.kind === 'hd'
        ? createHdWallet(sourceOf(entry), account, networkId)
        : createWallet(deserialiseKey(entry.key), networkId));
    }
    return built.get(id);
  }

  async function currentWallet(s) {
    const entry = activeOf(s);
    return entry ? walletFor(entry, s.networkId) : undefined;
  }

  async function log(entry) {
    const s = await state();
    const activity = [{ at: now(), ...entry }, ...s.activity].slice(0, ACTIVITY_LIMIT);
    await storage.set({ activity });
  }

  async function connectedWallet(origin) {
    const s = await state();
    if (!s.approvedOrigins.includes(origin)) {
      throw new APIError(APIErrorCode.Refused, 'this site is not connected; call enable() first');
    }
    const wallet = await currentWallet(s);
    if (!wallet) {
      throw new APIError(APIErrorCode.AccountChange, 'the wallet has no key any more; call enable() again');
    }
    return wallet;
  }

  async function saveWallets(wallets, extra = {}) {
    await storage.set({ wallets, ...extra });
  }

  const pageMethods = {
    async isEnabled(origin) {
      const s = await state();
      return Boolean(activeOf(s)) && s.approvedOrigins.includes(origin);
    },

    /**
     * Connect. A site that asks for CIP-104 (`{ extensions: [{ cip: 104 }] }`)
     * gets one more line in the same window: share the public keys of this
     * wallet's accounts too — one approval instead of two.
     */
    async enable(origin, [options] = []) {
      const before = await state();
      if (activeOf(before) && before.approvedOrigins.includes(origin)) return true;

      const wantsKeys = Array.isArray(options?.extensions) && options.extensions.some((e) => e?.cip === ACCOUNT_KEY_CIP);
      const entry = activeOf(before);
      const decision = decisionOf(await askUser({
        kind: 'connect',
        origin,
        shareKeys: wantsKeys && entry?.kind === 'hd',
        accounts: wantsKeys && entry?.kind === 'hd' ? accountList(entry, before.networkId).map((a) => a.index) : [],
      }));
      const after = await state();
      const active = activeOf(after);
      if (!decision.approved || !active) {
        await log({ origin, kind: 'connect', outcome: 'declined' });
        throw new APIError(APIErrorCode.Refused, 'the connection was declined');
      }
      const patch = {};
      if (!after.approvedOrigins.includes(origin)) patch.approvedOrigins = [...after.approvedOrigins, origin];
      if (wantsKeys && decision.shareKeys && active.kind === 'hd' && !after.keyGrants.includes(grantOf(origin, active.id))) {
        patch.keyGrants = [...after.keyGrants, grantOf(origin, active.id)];
      }
      if (Object.keys(patch).length) await storage.set(patch);
      await log({ origin, kind: 'connect', outcome: 'approved' });
      if (patch.keyGrants) await log({ origin, kind: 'account-keys', outcome: 'approved', address: `${accountList(active, after.networkId).length} accounts` });
      return true;
    },

    async getNetworkId(origin) {
      return (await connectedWallet(origin)).networkId;
    },
    async getExtensions(origin) {
      await connectedWallet(origin);
      const s = await state();
      return s.keyGrants.includes(grantOf(origin, s.activeWalletId)) ? [{ cip: ACCOUNT_KEY_CIP }] : [];
    },
    // A test wallet has no chain behind it: no UTxOs, a zero balance.
    async getUtxos(origin) {
      await connectedWallet(origin);
      return [];
    },
    async getCollateral(origin) {
      await connectedWallet(origin);
      return [];
    },
    async getBalance(origin) {
      await connectedWallet(origin);
      return '00';
    },
    async getUsedAddresses(origin) {
      return [(await connectedWallet(origin)).paymentAddressHex];
    },
    async getUnusedAddresses(origin) {
      await connectedWallet(origin);
      return [];
    },
    async getChangeAddress(origin) {
      return (await connectedWallet(origin)).paymentAddressHex;
    },
    /**
     * The active account's stake address first, then the wallet's other
     * accounts in use — every account this wallet will sign for (CIP-30
     * allows a list). A site can tell which of its accounts it can sign for
     * now without asking for anything more.
     */
    async getRewardAddresses(origin) {
      const wallet = await connectedWallet(origin);
      const s = await state();
      const entry = activeOf(s);
      const others = entry?.kind === 'hd'
        ? (entry.accounts ?? []).filter((a) => a.index !== wallet.accountIndex).map((a) => {
          const bytes = new Uint8Array(29);
          bytes[0] = 0xe0 | s.networkId;
          bytes.set(fromHex(a.stakeKeyHashHex), 1);
          return toHex(bytes);
        })
        : [];
      return [wallet.rewardAddressHex, ...others];
    },

    /**
     * The active account's public key (CIP-104 style: public key ‖ chain
     * code, hex). It lets a site list every address of the account; it
     * cannot spend. Asked for every time.
     */
    async getAccountPub(origin) {
      const wallet = await connectedWallet(origin);
      if (wallet.kind !== 'hd') {
        throw new APIError(APIErrorCode.InvalidRequest, 'this wallet is a single key, not a recovery phrase: it has no account public key');
      }
      const s = await state();
      if (s.keyGrants.includes(grantOf(origin, s.activeWalletId))) return wallet.accountPublicKeyHex;
      const approved = await askUser({
        kind: 'account-key',
        origin,
        accountIndex: wallet.accountIndex,
        accountPath: wallet.accountPath,
        rewardAddress: wallet.rewardAddress,
        networkId: wallet.networkId,
      });
      if (!approved) {
        await log({ origin, kind: 'account-key', outcome: 'declined', address: wallet.rewardAddress });
        throw new APIError(APIErrorCode.Refused, 'the person declined to share the account public key');
      }
      await log({ origin, kind: 'account-key', outcome: 'approved', address: wallet.rewardAddress });
      return wallet.accountPublicKeyHex;
    },

    /**
     * Every account of the active wallet at once — the ones in use and the
     * next one — as { index, publicKeyHex, rewardAddress }. A site granted
     * keys when it connected gets them without a window; otherwise one
     * window asks for all of them together.
     */
    async getAccountPubs(origin) {
      await connectedWallet(origin);
      const s = await state();
      const entry = activeOf(s);
      if (entry?.kind !== 'hd') {
        throw new APIError(APIErrorCode.InvalidRequest, 'this wallet is a single key, not a recovery phrase: it has no account public keys');
      }
      const accounts = accountList(entry, s.networkId);
      if (!s.keyGrants.includes(grantOf(origin, entry.id))) {
        const decision = decisionOf(await askUser({ kind: 'account-keys', origin, walletName: entry.name, accounts, networkId: s.networkId }));
        if (!decision.approved) {
          await log({ origin, kind: 'account-keys', outcome: 'declined', address: `${accounts.length} accounts` });
          throw new APIError(APIErrorCode.Refused, 'the person declined to share the account public keys');
        }
        const now = await state();
        if (!now.keyGrants.includes(grantOf(origin, entry.id))) await storage.set({ keyGrants: [...now.keyGrants, grantOf(origin, entry.id)] });
        await log({ origin, kind: 'account-keys', outcome: 'approved', address: `${accounts.length} accounts` });
      }
      const out = [];
      for (const a of accounts) {
        const hd = await walletFor({ ...entry, activeAccount: a.index }, s.networkId);
        out.push({ index: a.index, publicKeyHex: hd.accountPublicKeyHex, rewardAddress: hd.rewardAddress });
      }
      return out;
    },

    /** Which of its wallets is active, by name ("Frank"): the extension's name alone says nothing. */
    async getWalletName(origin) {
      await connectedWallet(origin);
      return activeOf(await state())?.name ?? null;
    },

    async getAccountIndex(origin) {
      const wallet = await connectedWallet(origin);
      if (wallet.kind !== 'hd') {
        throw new APIError(APIErrorCode.InvalidRequest, 'this wallet is a single key, not a recovery phrase: it has no accounts');
      }
      return wallet.accountIndex;
    },

    async signData(origin, [address, payloadHex] = []) {
      const wallet = await connectedWallet(origin);
      const mine = await wallet.keyFor(address);
      if (!mine) {
        throw new DataSignError(1, 'this wallet holds no key for that address');
      }
      if (typeof payloadHex !== 'string' || !/^([0-9a-fA-F]{2})*$/.test(payloadHex)) {
        throw new APIError(APIErrorCode.InvalidRequest, 'the payload must be a hex string');
      }
      const bech32 = encodeBech32(
        mine.kind === 'stake' ? (wallet.networkId === 1 ? 'stake' : 'stake_test') : wallet.networkId === 1 ? 'addr' : 'addr_test',
        mine.bytes,
      );
      const approved = await askUser({
        kind: 'sign',
        origin,
        address: bech32,
        addressKind: mine.kind,
        keyPath: mine.key.path ?? null,
        networkId: wallet.networkId,
        payload: describePayload(payloadHex),
      });
      if (!approved) {
        await log({ origin, kind: 'sign', outcome: 'declined', address: bech32 });
        throw new DataSignError(3, 'the person declined to sign');
      }
      // Re-read: the wallet may have been changed while the window was open.
      const still = await connectedWallet(origin);
      if (still.rewardAddressHex !== wallet.rewardAddressHex || still.networkId !== wallet.networkId) {
        throw new APIError(APIErrorCode.AccountChange, 'the wallet changed while the request was open');
      }
      const signed = await still.signData(address, payloadHex);
      await log({ origin, kind: 'sign', outcome: 'approved', address: bech32 });
      return signed;
    },

    /**
     * CIP-30 signTx: sign a transaction with this wallet's keys, after the
     * person has seen what it does. Keys are found from the body's required
     * signers, in any account of the active wallet (and the next one, which
     * a site may have been given as an inbox). Returns the witness set.
     */
    async signTx(origin, [txHex, partialSign] = []) {
      await connectedWallet(origin);
      const s = await state();
      const entry = activeOf(s);
      let tx;
      try {
        tx = readTx(txHex);
      } catch (error) {
        throw new APIError(APIErrorCode.InvalidRequest, `this is not a transaction this wallet can read: ${error.message}`);
      }
      if (tx.hasOtherFields) throw new APIError(APIErrorCode.InvalidRequest, 'this wallet signs payments and native-script mints only');
      if (tx.requiredSigners.length === 0) {
        throw Object.assign(new Error('this wallet has no chain to look inputs up on: it signs transactions that name their signers'), { code: TxSignErrorCode.ProofGeneration, info: 'the transaction names no signers' });
      }
      const wallets = [];
      if (entry.kind === 'hd') {
        const indices = [...new Set([...(entry.accounts ?? []).map((a) => a.index), Math.max(-1, ...(entry.accounts ?? []).map((a) => a.index)) + 1])];
        for (const index of indices) wallets.push(await walletFor({ ...entry, activeAccount: index }, s.networkId));
      } else {
        wallets.push(await currentWallet(s));
      }
      const keyForHash = async (hashHex) => {
        const probe = toHex(addressOf.enterprise(s.networkId, fromHex(hashHex)));
        for (const w of wallets) {
          const found = await w.keyFor(probe);
          if (found) return { key: found.key, accountIndex: w.accountIndex ?? null };
        }
        return undefined;
      };
      const keys = [];
      const missing = [];
      for (const hash of tx.requiredSigners) {
        const found = await keyForHash(hash);
        if (found?.key) keys.push({ hash, ...found });
        else missing.push(hash);
      }
      if (keys.length === 0 || (missing.length > 0 && !partialSign)) {
        throw Object.assign(new Error('this wallet does not hold every key this transaction needs'), { code: TxSignErrorCode.ProofGeneration, info: 'this wallet does not hold every key this transaction needs' });
      }
      const outputs = [];
      for (const o of tx.outputs) {
        const own = await keyForHash(toHex(o.addressBytes.subarray(1, 29)));
        outputs.push({
          address: o.address,
          lovelace: o.lovelace.toString(),
          tokens: o.tokens.map((t) => ({ name: t.name, policy: t.policy, quantity: t.quantity.toString() })),
          yours: Boolean(own),
          accountIndex: own?.accountIndex ?? null,
        });
      }
      const accounts = [...new Set(keys.map((k) => k.accountIndex))];
      const approved = await askUser({
        kind: 'sign-tx',
        origin,
        walletName: entry.name,
        networkId: s.networkId,
        outputs,
        mint: tx.mint.map((m) => ({ name: m.name, policy: m.policy, quantity: m.quantity.toString() })),
        fee: tx.fee.toString(),
        inputs: tx.inputs,
        keys: keys.length,
        accounts,
      });
      if (!(approved === true || approved?.approved)) {
        await log({ origin, kind: 'sign-tx', outcome: 'declined', address: `${tx.outputs.length} outputs` });
        throw Object.assign(new Error('the person declined to sign'), { code: TxSignErrorCode.UserDeclined, info: 'the person declined to sign the transaction' });
      }
      const witnesses = [];
      for (const k of keys) witnesses.push([k.key.publicKey, await signExtended(k.key.extended, tx.bodyHash)]);
      await log({ origin, kind: 'sign-tx', outcome: 'approved', address: `${tx.outputs.length} outputs` });
      return toHex(encodeCbor(new Map([[0, witnesses]])));
    },
    async submitTx(origin) {
      await connectedWallet(origin);
      throw Object.assign(new Error('the Cardafin Web Wallet has no chain to submit to'), {
        code: 1, info: 'the Cardafin Web Wallet has no chain to submit to',
      });
    },
  };

  /** The wallet as its own pages see it. Never includes a secret. */
  async function status() {
    const s = await state();
    const entry = activeOf(s);
    const wallet = entry ? await currentWallet(s).catch(() => undefined) : undefined;
    return {
      name: WALLET_NAME,
      hasKey: Boolean(wallet),
      networkId: s.networkId,
      keyFormat: entry?.kind === 'hd' ? (entry.rootHex ? 'root key' : entry.accountXprvHex ? 'account key' : 'recovery phrase') : entry?.key?.format,
      walletId: entry?.id ?? null,
      walletName: entry?.name ?? null,
      walletKind: entry?.kind ?? null,
      accountIndex: wallet?.accountIndex ?? null,
      accountPath: wallet?.accountPath ?? null,
      rewardAddress: wallet?.rewardAddress,
      paymentAddress: wallet?.paymentAddress,
      publicKeyHex: wallet?.publicKeyHex,
      wallets: s.wallets.map((w) => ({
        id: w.id,
        name: w.name,
        kind: w.kind,
        /** What it came from: a recovery phrase, a root key, one account's key, or a single key. */
        source: w.kind !== 'hd' ? 'key' : w.rootHex ? 'root' : w.accountXprvHex ? 'account' : 'phrase',
        color: w.color ?? '#9fb9d3',
        builtin: Boolean(w.builtin),
        active: w.id === s.activeWalletId,
        activeAccount: w.kind === 'hd' ? w.activeAccount ?? 0 : null,
        accounts: (w.accounts ?? []).map((a) => ({ index: a.index, rewardAddress: rewardAddressOf(a.stakeKeyHashHex, s.networkId) })),
      })),
      approvedOrigins: s.approvedOrigins,
      /** Sites that may read the active wallet's account keys without asking. */
      keyOrigins: s.keyGrants.filter((g) => g.startsWith(`${entry?.id} `)).map((g) => g.slice(g.indexOf(' ') + 1)),
      activity: s.activity,
    };
  }

  async function addWallet(wallet, { disconnect = true } = {}) {
    const s = await state();
    const wallets = [...s.wallets.filter((w) => w.id !== wallet.id), wallet];
    // A new key is a new account: every site has to ask again.
    await saveWallets(wallets, { activeWalletId: wallet.id, ...(disconnect ? { approvedOrigins: [], keyGrants: [] } : {}) });
    return status();
  }

  async function hdWallet(id, name, mnemonic, extra = {}) {
    return hdWalletFrom(id, name, { entropyHex: toHex(await mnemonicToEntropy(mnemonic)) }, extra);
  }

  /** An HD wallet from whatever it derives from: { entropyHex } | { rootHex } | { accountXprvHex, accountOnly }. */
  async function hdWalletFrom(id, name, secret, extra = {}) {
    const entry = { id, name, kind: 'hd', ...secret };
    const first = secret.accountOnly ?? 0;
    const count = secret.accountXprvHex ? 1 : extra.accountsInUse ?? 1;
    const accounts = [];
    for (let i = first; i < first + count; i += 1) accounts.push(await accountEntry(sourceOf(entry), i));
    return { ...entry, accounts, activeAccount: first, color: extra.color ?? '#72bbec', ...(extra.builtin ? { builtin: true } : {}) };
  }

  const walletMethods = {
    status,

    /**
     * Anything a person pastes, worked out (lib/keys.js identifySecret): a
     * recovery phrase or a root key becomes a wallet with accounts; an account
     * key a one-account wallet; any other signing key a single-key wallet.
     * `name` is optional.
     */
    async importKey([text, name] = []) {
      const given = typeof name === 'string' && name.trim() ? name.trim().slice(0, 40) : null;
      const found = await identifySecret(text);
      const s = await state();
      const join = (hex) => s.wallets.find((w) => w.entropyHex === hex || w.rootHex === hex || w.accountXprvHex === hex);
      if (found.type === 'phrase') {
        const hex = toHex(found.entropy);
        if (join(hex)) throw new Error(`this wallet is already here, as “${join(hex).name}”`);
        return addWallet(await hdWalletFrom(randomId('phrase'), given ?? 'Restored wallet', { entropyHex: hex }, { color: colorFor(given ?? hex) }));
      }
      if (found.type === 'root') {
        const hex = toHex(new Uint8Array([...found.master.kL, ...found.master.kR, ...found.master.chainCode]));
        if (join(hex)) throw new Error(`this wallet is already here, as “${join(hex).name}”`);
        return addWallet(await hdWalletFrom(randomId('root'), given ?? 'Imported root key', { rootHex: hex }, { color: colorFor(given ?? hex) }));
      }
      if (found.type === 'account') {
        const hex = toHex(new Uint8Array([...found.account.kL, ...found.account.kR, ...found.account.chainCode]));
        if (join(hex)) throw new Error(`this account is already here, as “${join(hex).name}”`);
        return addWallet(await hdWalletFrom(randomId('acct'), given ?? 'Imported account', { accountXprvHex: hex, accountOnly: 0 }, { color: colorFor(given ?? hex) }));
      }
      const hash = toHex(blake2b224(await publicKeyOf(found.parsed))).slice(0, 10);
      return addWallet({ id: `key-${hash}`, name: given ?? 'Imported key', kind: 'key', key: serialiseKey(found.parsed), color: '#9fb9d3' });
    },

    /** What `importKey` would make of a text, without adding anything: for the form to say before you press. */
    async identify([text] = []) {
      const found = await identifySecret(text);
      return { type: found.type, label: found.label };
    },

    /**
     * A new wallet with a fresh 24-word recovery phrase. Returns the status
     * and the phrase, shown once so the person can write it down.
     */
    async createWallet([name] = []) {
      const s = await state();
      const n = s.wallets.filter((w) => w.name.startsWith('My wallet')).length + 1;
      const given = typeof name === 'string' && name.trim() ? name.trim().slice(0, 40) : n === 1 ? 'My wallet' : `My wallet ${n}`;
      const phrase = await generateMnemonic(24);
      const status = await addWallet(await hdWallet(randomId('new'), given, phrase, { color: colorFor(given) }));
      return { status, phrase };
    },

    async renameWallet([id, name] = []) {
      const clean = String(name ?? '').trim().slice(0, 40);
      if (!clean) throw new Error('a wallet needs a name');
      const s = await state();
      if (!s.wallets.some((w) => w.id === id)) throw new Error('no such wallet');
      await saveWallets(s.wallets.map((w) => (w.id === id ? { ...w, name: clean } : w)));
      return status();
    },

    /** Switch wallet and account in one step: what the wallet list's rows do. */
    async selectWalletAccount([id, index] = []) {
      const s = await state();
      const entry = s.wallets.find((w) => w.id === id);
      if (!entry) throw new Error('no such wallet');
      if (entry.kind === 'hd' && Number.isInteger(index)) {
        if (!entry.accounts.some((a) => a.index === index)) throw new Error(`no account ${index}`);
        await saveWallets(s.wallets.map((w) => (w.id === id ? { ...w, activeAccount: index } : w)), { activeWalletId: id });
      } else await storage.set({ activeWalletId: id });
      return status();
    },

    /** A brand-new recovery phrase (what "Create a wallet" does, without showing the words). */
    async generateKey() {
      return (await walletMethods.createWallet([])).status;
    },

    /**
     * Test wallets new since `offered` (their ids): added once each. One a
     * person removed stays removed — it is in `offered`. Returns the status
     * and every fixture id, to remember as offered.
     */
    async offerTestWallets([offered = []] = []) {
      const s = await state();
      const wallets = [...s.wallets];
      for (const t of TEST_WALLETS) {
        if (offered.includes(t.id) || wallets.some((w) => w.id === t.id)) continue;
        wallets.push(await hdWallet(t.id, t.name, t.mnemonic, { color: t.color, accountsInUse: t.accounts, builtin: true }));
      }
      await saveWallets(wallets, { activeWalletId: s.activeWalletId ?? wallets[0]?.id ?? null });
      return { status: await status(), offered: TEST_WALLETS.map((t) => t.id) };
    },

    /** The ten test wallets (Alice … Judy), added once each. */
    async loadTestWallets() {
      const s = await state();
      const wallets = [...s.wallets];
      for (const t of TEST_WALLETS) {
        if (wallets.some((w) => w.id === t.id)) continue;
        wallets.push(await hdWallet(t.id, t.name, t.mnemonic, { color: t.color, accountsInUse: t.accounts, builtin: true }));
      }
      await saveWallets(wallets, { activeWalletId: s.activeWalletId ?? wallets[0]?.id ?? null });
      return status();
    },

    /** Forget every wallet. */
    async forgetKey() {
      built.clear();
      await storage.set({ wallets: [], activeWalletId: null, approvedOrigins: [], keyGrants: [] });
      return status();
    },

    async removeWallet([id] = []) {
      const s = await state();
      const wallets = s.wallets.filter((w) => w.id !== id);
      const activeWalletId = s.activeWalletId === id ? wallets[0]?.id ?? null : s.activeWalletId;
      await saveWallets(wallets, { activeWalletId, keyGrants: s.keyGrants.filter((g) => !g.startsWith(`${id} `)), ...(s.activeWalletId === id ? { approvedOrigins: [] } : {}) });
      return status();
    },

    /** Switch wallet. Connected sites stay connected, as in real wallets; they see the new account. */
    async selectWallet([id] = []) {
      const s = await state();
      if (!s.wallets.some((w) => w.id === id)) throw new Error('no such wallet');
      await storage.set({ activeWalletId: id });
      return status();
    },

    async selectAccount([index] = []) {
      const s = await state();
      const entry = activeOf(s);
      if (entry?.kind !== 'hd') throw new Error('only a recovery-phrase wallet has accounts');
      if (!entry.accounts.some((a) => a.index === index)) throw new Error(`no account ${index}; add it first`);
      await saveWallets(s.wallets.map((w) => (w.id === entry.id ? { ...w, activeAccount: index } : w)));
      return status();
    },

    /** The next account (CIP-1852 account index), made active. */
    async addAccount() {
      const s = await state();
      const entry = activeOf(s);
      if (entry?.kind !== 'hd') throw new Error('only a recovery-phrase wallet has accounts');
      if (entry.accountXprvHex) throw new Error('this wallet is one account\'s key: it has no other accounts');
      const index = Math.max(-1, ...entry.accounts.map((a) => a.index)) + 1;
      const account = await accountEntry(sourceOf(entry), index);
      await saveWallets(s.wallets.map((w) => (w.id === entry.id ? { ...w, accounts: [...w.accounts, account], activeAccount: index } : w)));
      return status();
    },

    async setNetwork([networkId] = []) {
      if (networkId !== 0 && networkId !== 1) throw new Error('network id must be 0 or 1');
      await storage.set({ networkId, approvedOrigins: [], keyGrants: [] });
      return status();
    },
    async disconnect([origin] = []) {
      const s = await state();
      await storage.set({ approvedOrigins: s.approvedOrigins.filter((o) => o !== origin), keyGrants: s.keyGrants.filter((g) => !g.endsWith(` ${origin}`)) });
      return status();
    },

    /** The active account's public key, as a wallet exports it (acct_xvk1…): for pasting into a site by hand. */
    async exportAccountKey() {
      const s = await state();
      const wallet = await currentWallet(s);
      if (!wallet || wallet.kind !== 'hd') throw new Error('only a recovery-phrase wallet has an account key');
      return { accountIndex: wallet.accountIndex, path: wallet.accountPath, acctXvk: encodeBech32('acct_xvk', fromHex(wallet.accountPublicKeyHex)), hex: wallet.accountPublicKeyHex };
    },
  };

  return {
    async page(origin, method, params = []) {
      if (typeof origin !== 'string' || origin === '' || origin === 'null') {
        throw new APIError(APIErrorCode.Refused, 'requests must come from a page with an origin');
      }
      const handler = Object.hasOwn(pageMethods, method) ? pageMethods[method] : undefined;
      if (!handler) throw new APIError(APIErrorCode.InvalidRequest, `unknown CIP-30 method "${method}"`);
      return handler(origin, Array.isArray(params) ? params : []);
    },
    async wallet(method, params = []) {
      const handler = Object.hasOwn(walletMethods, method) ? walletMethods[method] : undefined;
      if (!handler) throw new Error(`unknown wallet method "${method}"`);
      return handler(Array.isArray(params) ? params : []);
    },
  };
}
