// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The dApp connector (CIP-30), with no browser in it. The service builds one
// with a context (who is connected, the account a site sees, the approval
// queue, the signer) and the background calls handle(origin, method, args)
// for each message content/bridge.js relays. The origin is the one Chrome
// reports for the sender, never anything the page says.
//
// Values are hex: addresses as their raw bytes, balances as a CBOR Value,
// UTxOs as CBOR TransactionUnspentOutput, signTx as a CBOR witness set — all
// encoded with the vendored core. Errors are CIP-30's: { kind, code, info }
// (+ maxSize for PaginateError), which content/inject.js hands to the page.
//
// Decoding a dApp's transaction needs more of CBOR than core/cbor.ts (COSE
// only) or core/tx.ts (payments and mints only) will read — certificates,
// withdrawals, collateral, Plutus fields — so a small general reader is here.
// It reads; it never re-encodes: the body hash is over the bytes as sent.

import { blake2b } from '../vendor/core/blake2b.js';
import { encodeCbor } from '../vendor/core/cbor.js';
import { encodeOutput, encodeWitnessSet } from '../vendor/core/tx.js';
import { Declined } from './approvals.js';
import { addressBytes, bech32Address, concat, fromHex, toHex } from './keyring.js';

export const APIErrorCode = { InvalidRequest: -1, InternalError: -2, Refused: -3, AccountChange: -4 };
export const TxSignErrorCode = { ProofGeneration: 1, UserDeclined: 2 };
export const DataSignErrorCode = { ProofGeneration: 1, AddressNotPK: 2, UserDeclined: 3 };
export const TxSendErrorCode = { Refused: 1, Failure: 2 };

export class Cip30Error extends Error {
  constructor(kind, code, info, extra = {}) {
    super(info);
    this.name = kind;
    this.kind = kind;
    this.code = code;
    this.info = info;
    Object.assign(this, extra);
  }

  toWire() {
    const out = { kind: this.kind, code: this.code, info: this.info };
    if (this.kind === 'PaginateError') return { kind: this.kind, maxSize: this.maxSize };
    return out;
  }
}

const apiError = (code, info) => new Cip30Error('APIError', code, info);
const invalid = (info) => apiError(APIErrorCode.InvalidRequest, info);

/** Any thrown thing -> what the page receives. Never more than a code and a sentence. */
export function toWireError(error) {
  if (error instanceof Cip30Error) return error.toWire();
  return { kind: 'APIError', code: APIErrorCode.InternalError, info: 'the wallet could not answer' };
}

// --- a general CBOR reader -------------------------------------------------------------------

class CborError extends Error {}

/** Read one item at `pos`: { value, start, end }. Ints are bigint; maps are { map: [[k, v]] }; tags { tag, value }. */
export function readCbor(bytes, pos = 0, depth = 0) {
  if (depth > 64) throw new CborError('nested too deep');
  const start = pos;
  if (pos >= bytes.length) throw new CborError('truncated');
  const initial = bytes[pos++];
  const major = initial >> 5;
  const info = initial & 31;

  const readArg = () => {
    if (info < 24) return BigInt(info);
    const size = { 24: 1, 25: 2, 26: 4, 27: 8 }[info];
    if (!size) throw new CborError('bad length');
    if (pos + size > bytes.length) throw new CborError('truncated');
    let n = 0n;
    for (let i = 0; i < size; i += 1) n = (n << 8n) | BigInt(bytes[pos++]);
    return n;
  };
  const len = (n) => {
    if (n > BigInt(bytes.length)) throw new CborError('truncated');
    return Number(n);
  };

  if (major === 0) return { value: readArg(), start, end: pos };
  if (major === 1) return { value: -1n - readArg(), start, end: pos };
  if (major === 2 || major === 3) {
    let data;
    if (info === 31) {
      const chunks = [];
      while (bytes[pos] !== 0xff) {
        const c = readCbor(bytes, pos, depth + 1);
        if (!(c.value instanceof Uint8Array) && typeof c.value !== 'string') throw new CborError('bad chunk');
        chunks.push(typeof c.value === 'string' ? new TextEncoder().encode(c.value) : c.value);
        pos = c.end;
        if (pos >= bytes.length) throw new CborError('truncated');
      }
      pos += 1;
      data = concat(...chunks);
    } else {
      const n = len(readArg());
      if (pos + n > bytes.length) throw new CborError('truncated');
      data = bytes.slice(pos, pos + n);
      pos += n;
    }
    return { value: major === 2 ? data : new TextDecoder().decode(data), start, end: pos };
  }
  if (major === 4 || major === 5) {
    const items = [];
    const count = info === 31 ? Infinity : len(readArg()) * (major === 5 ? 2 : 1);
    while (items.length < count) {
      if (count === Infinity && bytes[pos] === 0xff) {
        pos += 1;
        break;
      }
      const item = readCbor(bytes, pos, depth + 1);
      items.push(item.value);
      pos = item.end;
    }
    if (major === 4) return { value: items, start, end: pos };
    const map = [];
    for (let i = 0; i < items.length; i += 2) map.push([items[i], items[i + 1]]);
    return { value: { map }, start, end: pos };
  }
  if (major === 6) {
    const tag = Number(readArg());
    const inner = readCbor(bytes, pos, depth + 1);
    return { value: { tag, value: inner.value }, start, end: inner.end };
  }
  if (info === 20) return { value: false, start, end: pos };
  if (info === 21) return { value: true, start, end: pos };
  if (info === 22 || info === 23) return { value: null, start, end: pos };
  throw new CborError('unsupported CBOR item');
}

const isMap = (v) => v && typeof v === 'object' && Array.isArray(v.map);
const mapGet = (m, key) => m.map.find(([k]) => k === BigInt(key))?.[1];
const setItems = (v) => (Array.isArray(v) ? v : v && v.tag === 258 && Array.isArray(v.value) ? v.value : []);

function hexArg(value, what) {
  if (typeof value !== 'string' || value.length === 0 || value.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(value)) throw invalid(`${what} must be hex`);
  return fromHex(value);
}

/** A CBOR Value (coin / [coin, multiasset]) -> { unit: bigint }. */
export function decodeValue(hex) {
  const bytes = hexArg(hex, 'amount');
  let item;
  try {
    item = readCbor(bytes);
  } catch {
    throw invalid('amount is not CBOR');
  }
  if (item.end !== bytes.length) throw invalid('amount has trailing bytes');
  const v = item.value;
  if (typeof v === 'bigint') return { lovelace: v };
  if (!Array.isArray(v) || typeof v[0] !== 'bigint' || !isMap(v[1])) throw invalid('amount is a coin or [coin, multiasset]');
  const out = { lovelace: v[0] };
  for (const [policy, names] of v[1].map) {
    if (!(policy instanceof Uint8Array) || policy.length !== 28 || !isMap(names)) throw invalid('a malformed multiasset');
    for (const [name, qty] of names.map) {
      if (!(name instanceof Uint8Array) || typeof qty !== 'bigint') throw invalid('a malformed asset');
      out[toHex(policy) + toHex(name)] = qty;
    }
  }
  return out;
}

const bigAssets = (assets) => Object.fromEntries(Object.entries(assets ?? {}).map(([u, q]) => [u, BigInt(q)]).filter(([, q]) => q !== 0n));

/** { unit: bigint } -> CBOR Value hex (the value half of a core-encoded output). */
export function encodeValue(assets, address) {
  const output = encodeOutput({ address, assets: { lovelace: 0n, ...bigAssets(assets) } });
  const prefix = 1 + encodeCbor(addressBytes(address)).length;
  return toHex(output.slice(prefix));
}

/** A core Utxo -> CBOR TransactionUnspentOutput hex: [[tx_id, index], output]. */
export function encodeUtxo(utxo) {
  const input = encodeCbor([fromHex(utxo.txHash), Number(utxo.outputIndex)]);
  return toHex(concat(Uint8Array.of(0x82), input, encodeOutput({ address: utxo.address, assets: bigAssets(utxo.assets) })));
}

/**
 * What a transaction asks of its signers. Reads the body as sent: its hash,
 * inputs, collateral, required signers, and the key credentials its
 * certificates and withdrawals name.
 */
export function analyseTx(txHex) {
  const bytes = hexArg(txHex, 'tx');
  let top;
  let body;
  try {
    top = readCbor(bytes);
    if (top.end !== bytes.length || !Array.isArray(top.value) || top.value.length < 3) throw new CborError('a transaction is [body, witnesses, valid, aux]');
    body = readCbor(bytes, bytes[0] === 0x9f ? 1 : bytes[0] - 0x80 < 24 ? 1 : 2);
  } catch (error) {
    throw invalid(`the transaction does not decode (${error.message})`);
  }
  if (!isMap(body.value)) throw invalid('a transaction body is a map');
  const bodyBytes = bytes.slice(body.start, body.end);
  const ref = (i) => {
    if (!Array.isArray(i) || !(i[0] instanceof Uint8Array) || typeof i[1] !== 'bigint') throw invalid('an input is [tx id, index]');
    return { txHash: toHex(i[0]), outputIndex: Number(i[1]) };
  };
  const credHash = (cred) => (Array.isArray(cred) && cred[0] === 0n && cred[1] instanceof Uint8Array ? toHex(cred[1]) : undefined);
  const stakeHashes = new Set();
  for (const cert of setItems(mapGet(body.value, 4))) {
    // [0, cred] (old registration) needs no witness; every other stake certificate names its credential second.
    if (Array.isArray(cert) && cert[0] !== 0n && typeof cert[0] === 'bigint' && cert[0] <= 14n) {
      const h = credHash(cert[1]);
      if (h) stakeHashes.add(h);
    }
  }
  const withdrawals = mapGet(body.value, 5);
  if (isMap(withdrawals)) {
    for (const [addr] of withdrawals.map) {
      if (addr instanceof Uint8Array && addr.length === 29 && addr[0] >> 4 === 0x0e) stakeHashes.add(toHex(addr.subarray(1)));
    }
  }
  const fee = mapGet(body.value, 2);
  return {
    hash: toHex(blake2b(bodyBytes, 32)),
    inputs: setItems(mapGet(body.value, 0)).map(ref),
    collateral: setItems(mapGet(body.value, 13)).map(ref),
    requiredSigners: setItems(mapGet(body.value, 14)).filter((s) => s instanceof Uint8Array).map(toHex),
    stakeHashes: [...stakeHashes],
    fee: typeof fee === 'bigint' ? fee.toString() : '0',
  };
}

// --- pagination, selection -------------------------------------------------------------------

/** CIP-30 Paginate { page, limit }: a slice, or PaginateError { maxSize } past the end. */
export function paginate(items, page) {
  if (page === undefined || page === null) return items;
  const p = page.page;
  const limit = page.limit;
  if (!Number.isInteger(p) || !Number.isInteger(limit) || p < 0 || limit < 1) throw invalid('paginate is { page ≥ 0, limit ≥ 1 }');
  const maxSize = Math.ceil(items.length / limit);
  if (p > 0 && p >= maxSize) throw new Cip30Error('PaginateError', undefined, 'page out of range', { maxSize });
  return items.slice(p * limit, (p + 1) * limit);
}

const lovelaceOf = (u) => BigInt(u.assets?.lovelace ?? 0);
const onlyAda = (u) => Object.entries(u.assets ?? {}).every(([unit, q]) => unit === 'lovelace' || BigInt(q) === 0n);

/** UTxOs that together hold at least `amount` ({ unit: bigint }), or null. Largest first per unit. */
export function selectUtxos(utxos, amount) {
  const need = Object.entries(amount).filter(([, q]) => q > 0n);
  const chosen = [];
  const have = {};
  const take = (u) => {
    chosen.push(u);
    for (const [unit, q] of Object.entries(u.assets ?? {})) have[unit] = (have[unit] ?? 0n) + BigInt(q);
  };
  for (const [unit, q] of need) {
    const candidates = utxos.filter((u) => !chosen.includes(u) && BigInt(u.assets?.[unit] ?? 0) > 0n).sort((a, b) => (BigInt(b.assets[unit]) > BigInt(a.assets[unit]) ? 1 : -1));
    for (const u of candidates) {
      if ((have[unit] ?? 0n) >= q) break;
      take(u);
    }
    if ((have[unit] ?? 0n) < q) return null;
  }
  return chosen;
}

export const COLLATERAL_DEFAULT = 5_000_000n;

/** Pure-ada UTxOs for collateral: the smallest single one that covers `amount`, else up to three largest. */
export function selectCollateral(utxos, amount = COLLATERAL_DEFAULT) {
  const pure = utxos.filter(onlyAda).sort((a, b) => (lovelaceOf(a) > lovelaceOf(b) ? 1 : -1));
  const single = pure.find((u) => lovelaceOf(u) >= amount);
  if (single) return [single];
  const picked = [];
  let total = 0n;
  for (const u of [...pure].reverse().slice(0, 3)) {
    picked.push(u);
    total += lovelaceOf(u);
    if (total >= amount) return picked;
  }
  return null;
}

// --- the API ---------------------------------------------------------------------------------

const hexOfAddress = (a) => toHex(addressBytes(a));

/**
 * ctx (from the service):
 *   network()                         -> 'preview' | …
 *   connection(origin)                -> site record, or undefined
 *   unlocked()                        -> boolean
 *   connect(origin)                   -> asks the person; resolves when connected, rejects Declined
 *   view(site)                        -> { kind, networkId, used[], unused[], change, reward, stakeHash, utxos() }
 *   approve(origin, site, kind, summary, onApprove) -> onApprove's result (approval queue)
 *   withSigner(site, password, fn)    -> fn(signer), keys wiped after
 *   summarise(txHex, view)            -> signTx summary (lib/tx.js decodeForApproval)
 *   loginUsername(origin, text)       -> '@username' if this is a cardafin sign-in on the linked server
 *   submit(txHex)                     -> tx hash
 */
export function createCip30(ctx) {
  async function site(origin) {
    const s = await ctx.connection(origin);
    if (!s) throw apiError(APIErrorCode.Refused, 'this site is not connected to Cardafin Wallet');
    if (!(await ctx.unlocked())) throw apiError(APIErrorCode.Refused, 'Cardafin Wallet is locked: open it and unlock');
    return s;
  }

  const methods = {
    async isEnabled(origin) {
      return (await ctx.connection(origin)) !== undefined;
    },

    async enable(origin) {
      if ((await ctx.connection(origin)) && (await ctx.unlocked())) return true;
      try {
        await ctx.connect(origin);
      } catch (error) {
        if (error?.declined) throw apiError(APIErrorCode.Refused, 'the person declined to connect');
        throw error;
      }
      return true;
    },

    async getExtensions(origin) {
      await site(origin);
      return [];
    },

    async getNetworkId(origin) {
      const s = await site(origin);
      return (await ctx.view(s)).networkId;
    },

    async getUtxos(origin, [amount, page] = []) {
      const s = await site(origin);
      const utxos = await (await ctx.view(s)).utxos();
      let list = utxos;
      if (amount !== undefined && amount !== null) {
        list = selectUtxos(utxos, decodeValue(amount));
        if (list === null) return null;
      }
      return paginate(list, page).map(encodeUtxo);
    },

    async getCollateral(origin, [params] = []) {
      const s = await site(origin);
      let amount = COLLATERAL_DEFAULT;
      if (params?.amount !== undefined && params?.amount !== null) {
        const raw = params.amount;
        amount = typeof raw === 'string' && !/^\d+$/.test(raw) ? decodeValue(raw).lovelace : BigInt(raw);
      }
      const picked = selectCollateral(await (await ctx.view(s)).utxos(), amount);
      return picked ? picked.map(encodeUtxo) : null;
    },

    async getBalance(origin) {
      const s = await site(origin);
      const view = await ctx.view(s);
      const total = {};
      for (const u of await view.utxos()) {
        for (const [unit, q] of Object.entries(u.assets ?? {})) total[unit] = (total[unit] ?? 0n) + BigInt(q);
      }
      return encodeValue(total, view.change);
    },

    async getUsedAddresses(origin, [page] = []) {
      const s = await site(origin);
      return paginate((await ctx.view(s)).used, page).map(hexOfAddress);
    },

    async getUnusedAddresses(origin) {
      const s = await site(origin);
      return (await ctx.view(s)).unused.map(hexOfAddress);
    },

    async getChangeAddress(origin) {
      const s = await site(origin);
      return hexOfAddress((await ctx.view(s)).change);
    },

    async getRewardAddresses(origin) {
      const s = await site(origin);
      return [hexOfAddress((await ctx.view(s)).reward)];
    },

    async signTx(origin, [txHex, partialSign = false] = []) {
      const s = await site(origin);
      const view = await ctx.view(s);
      const tx = analyseTx(txHex);
      if (view.kind !== 'hd') throw new Cip30Error('TxSignError', TxSignErrorCode.ProofGeneration, 'a watch-only wallet cannot sign');
      const own = new Map((await view.utxos()).map((u) => [`${u.txHash}#${u.outputIndex}`, u]));
      const needed = new Set();
      const foreignInputs = [];
      for (const input of [...tx.inputs, ...tx.collateral]) {
        const u = own.get(`${input.txHash}#${input.outputIndex}`);
        if (!u) {
          foreignInputs.push(input);
          continue;
        }
        const bytes = addressBytes(u.address);
        const type = bytes[0] >> 4;
        if (type === 0 || type === 2 || type === 4 || type === 6) needed.add(toHex(bytes.subarray(1, 29)));
      }
      for (const h of tx.requiredSigners) needed.add(h);
      for (const h of tx.stakeHashes) if (h === view.stakeHash) needed.add(h);
      // Inputs we do not own may be a script's (Plutus) or another wallet's; only the latter makes a full signature impossible.
      if (!partialSign && needed.size === 0) {
        throw new Cip30Error('TxSignError', TxSignErrorCode.ProofGeneration, 'this wallet holds none of the keys this transaction needs');
      }

      let summary;
      try {
        summary = await ctx.summarise(txHex, view);
      } catch {
        summary = { leaving: [], receiving: [], fee: tx.fee, to: [], raw: txHex, undecoded: true };
      }
      summary = { ...summary, raw: summary?.raw ?? txHex, partialSign: Boolean(partialSign) };

      let witnesses;
      try {
        witnesses = await ctx.approve(origin, s, 'signTx', summary, (password) =>
          ctx.withSigner(s, password, async (signer) => {
            const out = await signer.witness(tx.hash, [...needed]);
            const missingRequired = out.missing.filter((h) => tx.requiredSigners.includes(h) || tx.stakeHashes.includes(h));
            if (!partialSign && missingRequired.length > 0) {
              throw new Cip30Error('TxSignError', TxSignErrorCode.ProofGeneration, 'this transaction needs a key this wallet does not hold');
            }
            return out.witnesses;
          }),
        );
      } catch (error) {
        if (error?.declined) throw new Cip30Error('TxSignError', TxSignErrorCode.UserDeclined, 'the person declined to sign');
        throw error;
      }
      return toHex(encodeWitnessSet(witnesses));
    },

    async signData(origin, [address, payloadHex] = []) {
      const s = await site(origin);
      const view = await ctx.view(s);
      let bytes;
      try {
        bytes = addressBytes(address);
      } catch {
        throw invalid('address must be bech32 or hex');
      }
      hexArg(payloadHex ?? '', 'payload');
      if (view.kind !== 'hd') throw new Cip30Error('DataSignError', DataSignErrorCode.ProofGeneration, 'a watch-only wallet cannot sign');
      const type = bytes[0] >> 4;
      if (type === 0x01 || type === 0x03 || type === 0x05 || type === 0x07 || type === 0x0f) {
        throw new Cip30Error('DataSignError', DataSignErrorCode.AddressNotPK, 'that address is a script address');
      }
      const ownHex = new Set([...view.used, ...view.unused, view.change, view.reward].map(hexOfAddress));
      if (!ownHex.has(toHex(bytes)) && !(await ctx.ownsAddress?.(s, bytes))) {
        throw new Cip30Error('DataSignError', DataSignErrorCode.ProofGeneration, 'this wallet holds no key for that address');
      }
      const text = describePayload(payloadHex);
      const display = bech32Address(bytes);
      const username = text.kind === 'text' ? await ctx.loginUsername(origin, text.text) : undefined;
      const kind = username ? 'cardafinLogin' : 'signData';
      const summary = username ? { username, address: display, text: text.text } : { address: display, [text.kind]: text.text };
      try {
        return await ctx.approve(origin, s, kind, summary, (password) =>
          ctx.withSigner(s, password, async (signer) => {
            const signed = await signer.signData(bytes, payloadHex);
            if (!signed) throw new Cip30Error('DataSignError', DataSignErrorCode.ProofGeneration, 'this wallet holds no key for that address');
            return signed;
          }),
        );
      } catch (error) {
        if (error?.declined) throw new Cip30Error('DataSignError', DataSignErrorCode.UserDeclined, 'the person declined to sign');
        throw error;
      }
    },

    async submitTx(origin, [txHex] = []) {
      await site(origin);
      hexArg(txHex, 'tx');
      try {
        return await ctx.submit(txHex);
      } catch (error) {
        throw new Cip30Error('TxSendError', TxSendErrorCode.Failure, `the network refused the transaction: ${String(error?.message ?? error).slice(0, 200)}`);
      }
    },
  };

  return {
    methods: Object.keys(methods),
    async handle(origin, method, args = []) {
      const fn = Object.hasOwn(methods, method) ? methods[method] : undefined;
      if (!fn) throw invalid(`unknown method ${String(method).slice(0, 40)}`);
      try {
        return await fn(origin, Array.isArray(args) ? args : []);
      } catch (error) {
        if (error instanceof Cip30Error) throw error;
        if (error instanceof Declined) throw apiError(APIErrorCode.Refused, 'the person declined');
        if (error?.code === 'BAD_PASSWORD') throw error; // back to the approve page, not the site
        if (error?.code === 'LOCKED' || error?.code === 'REFUSED' || error?.code === 'MAINNET_DISABLED') throw apiError(APIErrorCode.Refused, error.message);
        if (error?.code === 'INVALID') throw invalid(error.message);
        throw apiError(APIErrorCode.InternalError, 'the wallet could not answer');
      }
    },
  };
}

/** The payload as a person should see it: text if it is printable UTF-8, else hex. */
export function describePayload(payloadHex) {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(fromHex(payloadHex));
    // eslint-disable-next-line no-control-regex
    if (!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) return { kind: 'text', text };
  } catch {
    // not UTF-8
  }
  return { kind: 'hex', text: payloadHex };
}
