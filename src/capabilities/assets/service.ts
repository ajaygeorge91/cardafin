// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Making your own tokens and NFTs — and burning them — from your own
// wallet. cardafin builds the transaction; the person's wallet signs it;
// nobody else's key is involved, cardafin's included.
//
//   * The policy is a native script locked to a payment key of the account
//     that pays (m/1852'/1815'/a'/0/0 when its key is known): `sig` alone —
//     you may mint more and burn for as long as you keep that wallet — or
//     `all [sig, before slot]` — nothing can be minted or burned under it
//     after that slot, so the supply is fixed for good. An NFT is one token
//     under a locked policy.
//   * The policy id is blake2b-224 of the script; the asset is policy id +
//     name. The script is kept (`token_policies`): it is the only way to mint
//     or burn under that policy again.
//   * CIP-25 metadata (label 721, version 1.0) names the token and carries an
//     NFT's picture. Ticker and decimals go in it too, for wallets and
//     indexers that read them there; the official home of a fungible token's
//     ticker and decimals is the Cardano Token Registry (CIP-26), which is a
//     separate, off-chain submission.
//   * Every transaction is time-limited (two hours, or the policy's lock if
//     sooner); an unsigned one expires after 15 minutes.

import type { Assets } from "../../core/assets.ts";
import { assetNameToHex, bytesToHex, hexToAssetName, hexToBytes, LOVELACE } from "../../core/assets.ts";
import { fail } from "../../core/errors.ts";
import { unitFingerprint } from "../../core/fingerprint.ts";
import type { Json } from "../../core/metadata.ts";
import { toMetadatum } from "../../core/metadata.ts";
import type { NativeScript } from "../../core/native-script.ts";
import { earliestBeforeSlot } from "../../core/native-script.ts";
import type { Result } from "../../core/result.ts";
import { ok } from "../../core/result.ts";
import { encodeAuxiliaryData, encodeTx, policyIdOf, witnessesFrom } from "../../core/tx.ts";
import { buildTx } from "../../core/tx-build.ts";
import type { Utxo } from "../../core/types.ts";
import type { ChainPorts } from "../types.ts";
import type { Clock } from "../../ports/clock.ts";
import type { AccountFunds } from "../../ports/funds.ts";
import type { Session } from "../../ports/sessions.ts";
import type { MintRecord, PolicyRecord, SqlTokenStore } from "./store.ts";

/** An unsigned mint is kept this long, then dropped. */
export const MINT_OPEN_FOR_MS = 15 * 60 * 1000;
/** A mint must be on chain within this many slots of being built. */
export const TX_VALID_SLOTS = 2 * 3600;
/** At most this many mints waiting for a signature per person. */
export const MAX_OPEN_MINTS = 5;
/** The longest lock that can be set: ten years. */
export const MAX_LOCK_MS = 10 * 365 * 24 * 3600 * 1000;
/** A picture carried in the metadata itself: kept small, since every byte costs a fee. */
export const MAX_INLINE_IMAGE = 6_000;
export const MAX_DESCRIPTION = 300;

export type TokensDeps = {
  store: SqlTokenStore;
  funds: AccountFunds;
  chain: ChainPorts;
  clock: Clock;
};

export type MintInput = {
  payFrom: string;
  kind: "token" | "nft";
  name: string;
  /** In the smallest unit, as a decimal string. An NFT is always 1. */
  quantity: string;
  ticker?: string;
  decimals?: number;
  description?: string;
  image?: string;
  /** Mint more under a policy of yours, or make a new one: open, or locked after a moment (ms). */
  policy: { id: string } | { lockAfter: number | null };
  changeAddress?: string;
};

export type MintQuote = {
  id: string;
  txHex: string;
  expiresAt: number;
  summary: {
    action: "mint" | "burn";
    unit: string;
    fingerprint: string;
    policyId: string;
    name: string;
    ticker: string | null;
    decimals: number;
    kind: "token" | "nft";
    quantity: string;
    fee: string;
    /** Ada that travels with the new tokens (their min-ada), back to your own account. */
    minAda: string;
    lockedAfter: number | null;
    newPolicy: boolean;
  };
};

export type TokenView = {
  unit: string;
  fingerprint: string;
  policyId: string;
  name: string;
  ticker: string | null;
  decimals: number;
  kind: "token" | "nft";
  /** Minted less burned, through cardafin. */
  supply: string;
  mints: number;
  burns: number;
  lastTxHash: string | null;
  lockedAfter: number | null;
  /** Whether more can be minted (or any burned) now. */
  open: boolean;
  payFrom: string;
};

const NAME_RE = /^[\x20-\x7e]{1,32}$/;
const TICKER_RE = /^[A-Z0-9]{1,9}$/;

/** A small picture for an NFT given none: its initials on a colour, as an SVG data URI. */
export function generatedImage(name: string): string {
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const hue = h % 360;
  const initials = name.replace(/[^A-Za-z0-9 ]/g, "").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("") || "#";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue} 70% 62%)"/><stop offset="1" stop-color="hsl(${(hue + 60) % 360} 60% 32%)"/></linearGradient></defs><rect width="96" height="96" rx="14" fill="url(#g)"/><text x="48" y="60" font-family="sans-serif" font-size="30" font-weight="700" text-anchor="middle" fill="#fff">${initials}</text></svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
}

export class TokensService {
  readonly #d: TokensDeps;

  constructor(deps: TokensDeps) {
    this.#d = deps;
  }

  #now(): number {
    return this.#d.clock.now();
  }

  async #slot(): Promise<Result<number>> {
    if (!this.#d.chain.submitter) return fail("NOT_CONFIGURED", "this server cannot submit transactions to a network yet");
    return ok(await this.#d.chain.submitter.currentSlot());
  }

  /** Your tokens: everything minted through cardafin, by unit, with what is left of it. */
  async list(session: Session): Promise<{ tokens: TokenView[] }> {
    const owner = session.accountId;
    await this.#d.store.expireStale(this.#now());
    const policies = new Map((await this.#d.store.policies(owner)).map((p) => [p.policyId, p]));
    const slot = this.#d.chain.submitter ? await this.#d.chain.submitter.currentSlot() : null;
    const byUnit = new Map<string, TokenView>();
    for (const m of await this.#d.store.mints(owner)) {
      if (m.status !== "minted") continue;
      const p = policies.get(m.policyId);
      const lock = p?.lockedAfterSlot ?? null;
      const t = byUnit.get(m.unit) ?? {
        unit: m.unit,
        fingerprint: unitFingerprint(m.unit),
        policyId: m.policyId,
        name: m.name,
        ticker: m.ticker,
        decimals: m.decimals,
        kind: m.kind,
        supply: "0",
        mints: 0,
        burns: 0,
        lastTxHash: null,
        lockedAfter: p?.lockedAfterAt ?? null,
        open: lock === null || (slot !== null && slot < lock),
        payFrom: p?.payFrom ?? m.payFrom,
      };
      t.supply = (BigInt(t.supply) + m.quantity).toString();
      if (m.quantity > 0n) t.mints += 1;
      else t.burns += 1;
      t.lastTxHash = m.txHash;
      byUnit.set(m.unit, t);
    }
    return { tokens: [...byUnit.values()] };
  }

  /** Build a mint: a new token or NFT, or more of one of yours. */
  async quoteMint(session: Session, input: MintInput): Promise<Result<MintQuote>> {
    const owner = session.accountId;
    await this.#d.store.expireStale(this.#now());
    if ((await this.#d.store.openCount(owner)) >= MAX_OPEN_MINTS) return fail("RATE_LIMITED", "you have several mints waiting for your signature: finish or cancel one first");
    const name = input.name.trim();
    if (!NAME_RE.test(name)) return fail("INVALID_REQUEST", "a token's name is 1–32 plain characters (letters, digits, spaces, punctuation)", { field: "name" });
    const kind = input.kind === "nft" ? "nft" : "token";
    const ticker = kind === "token" && input.ticker?.trim() ? input.ticker.trim().toUpperCase() : null;
    if (ticker !== null && !TICKER_RE.test(ticker)) return fail("INVALID_REQUEST", "a ticker is up to 9 capital letters or digits", { field: "ticker" });
    const decimals = kind === "nft" ? 0 : (input.decimals ?? 0);
    if (!Number.isInteger(decimals) || decimals < 0 || decimals > 12) return fail("INVALID_REQUEST", "decimals is a whole number 0–12", { field: "decimals" });
    if (!/^[0-9]{1,20}$/.test(input.quantity)) return fail("INVALID_AMOUNT", "the amount is a whole number of the smallest unit", { field: "quantity" });
    const quantity = kind === "nft" ? 1n : BigInt(input.quantity);
    if (quantity <= 0n || quantity > 2n ** 63n - 1n) return fail("INVALID_AMOUNT", "mint at least one, and at most 2^63 − 1, of the smallest unit", { field: "quantity" });
    const description = input.description?.trim() ?? "";
    if (description.length > MAX_DESCRIPTION) return fail("INVALID_REQUEST", `a description is at most ${MAX_DESCRIPTION} characters`, { field: "description" });
    let image = input.image?.trim() || null;
    if (image !== null && !/^(https:\/\/|ipfs:\/\/)\S{3,200}$/.test(image) && !(image.startsWith("data:image/") && image.length <= MAX_INLINE_IMAGE)) {
      return fail("INVALID_REQUEST", `a picture is an https:// or ipfs:// link, or a small data:image/… (at most ${MAX_INLINE_IMAGE} characters)`, { field: "image" });
    }
    if (kind === "nft" && image === null) image = generatedImage(name);

    const slot = await this.#slot();
    if (!slot.ok) return slot;
    const funds = await this.#d.funds.fundsOf(owner, input.payFrom, input.changeAddress ? { changeAddress: input.changeAddress } : {});
    if (!funds.ok) return funds;
    if (!funds.value.changeAddress) return fail("INVALID_REQUEST", "cardafin does not know an address of this account for the change yet: your wallet can give one", { reason: "need-change-address" });
    if (!funds.value.signingKeyHash) return fail("INVALID_REQUEST", "this account has no coins and shared no key: add ada to it, or connect its wallet again", { reason: "no-key" });

    // The policy: one of yours, or a new one locked to this account's key.
    let script: NativeScript;
    let newPolicy = false;
    let lockedAfter: number | null = null;
    if ("id" in input.policy) {
      const p = await this.#d.store.policy(input.policy.id);
      if (!p || p.ownerId !== owner) return fail("INVALID_REQUEST", "that is not a policy of yours", { field: "policy" });
      if (p.lockedAfterSlot !== null && slot.value >= p.lockedAfterSlot) return fail("INVALID_REQUEST", "this policy is locked: nothing more can be minted under it, ever", { reason: "locked" });
      script = p.script;
      lockedAfter = p.lockedAfterAt;
    } else {
      const sig: NativeScript = { type: "sig", keyHash: funds.value.signingKeyHash };
      const lock = kind === "nft" && input.policy.lockAfter === null ? this.#now() + 3600 * 1000 : input.policy.lockAfter;
      if (lock === null) script = sig;
      else {
        if (lock < this.#now() + 10 * 60 * 1000 || lock > this.#now() + MAX_LOCK_MS) return fail("INVALID_REQUEST", "a lock is at least 10 minutes and at most ten years from now", { field: "policy" });
        const lockSlot = slot.value + Math.floor((lock - this.#now()) / 1000);
        script = { type: "all", scripts: [sig, { type: "before", slot: lockSlot }] };
        lockedAfter = lock;
      }
      newPolicy = true;
    }
    const policyId = policyIdOf(script);
    const nameHex = assetNameToHex(name);
    if (!nameHex.ok) return nameHex;
    const unit = policyId + nameHex.value;
    if (kind === "nft" && (await this.#supplyOf(owner, unit)) > 0n) return fail("INVALID_REQUEST", "an NFT is one of a kind: this one already exists", { reason: "exists" });

    // CIP-25 metadata: what the token is called, and an NFT's picture.
    const fields: { [k: string]: Json } = { name };
    if (description) fields["description"] = description;
    if (image) {
      fields["image"] = image;
      const type = /^data:(image\/[a-z+.-]+)/.exec(image)?.[1];
      if (type) fields["mediaType"] = type;
    }
    if (ticker) fields["ticker"] = ticker;
    if (decimals) fields["decimals"] = decimals;
    const metadatum = toMetadatum({ [policyId]: { [name]: fields }, version: "1.0" });
    if (!metadatum.ok) return metadatum;
    const auxData = encodeAuxiliaryData([{ label: 721, value: metadatum.value }]);

    const to = funds.value.receiveAddress ?? funds.value.changeAddress;
    return this.#build(session, {
      action: "mint",
      script,
      policyId,
      unit,
      quantity,
      kind,
      name,
      ticker,
      decimals,
      payFrom: input.payFrom,
      lockedAfter,
      newPolicy,
      slot: slot.value,
      utxos: funds.value.utxos,
      changeAddress: funds.value.changeAddress,
      outputs: [{ address: to, assets: { [unit]: quantity } }],
      auxData,
    });
  }

  /** Build a burn: destroy some of a token of yours, held in the account you pay from. */
  async quoteBurn(session: Session, input: { unit: string; quantity: string; payFrom: string; changeAddress?: string }): Promise<Result<MintQuote>> {
    const owner = session.accountId;
    await this.#d.store.expireStale(this.#now());
    if ((await this.#d.store.openCount(owner)) >= MAX_OPEN_MINTS) return fail("RATE_LIMITED", "you have several mints waiting for your signature: finish or cancel one first");
    if (!/^[0-9a-f]{56,120}$/.test(input.unit)) return fail("INVALID_REQUEST", "unit is a policy id and an asset name, hex", { field: "unit" });
    if (!/^[0-9]{1,20}$/.test(input.quantity) || BigInt(input.quantity) <= 0n) return fail("INVALID_AMOUNT", "burn at least one of the smallest unit", { field: "quantity" });
    const quantity = BigInt(input.quantity);
    const policy = await this.#d.store.policy(input.unit.slice(0, 56));
    if (!policy || policy.ownerId !== owner) return fail("INVALID_REQUEST", "only tokens you made here can be burned here: their policy is yours", { field: "unit" });
    const slot = await this.#slot();
    if (!slot.ok) return slot;
    if (policy.lockedAfterSlot !== null && slot.value >= policy.lockedAfterSlot) return fail("INVALID_REQUEST", "this policy is locked: its tokens can no longer be minted or burned", { reason: "locked" });
    const funds = await this.#d.funds.fundsOf(owner, input.payFrom, input.changeAddress ? { changeAddress: input.changeAddress } : {});
    if (!funds.ok) return funds;
    if (!funds.value.changeAddress) return fail("INVALID_REQUEST", "cardafin does not know an address of this account for the change yet: your wallet can give one", { reason: "need-change-address" });
    const held = funds.value.utxos.reduce((n, u) => n + (u.assets[input.unit] ?? 0n), 0n);
    if (held < quantity) return fail("INSUFFICIENT_FUNDS", `this account holds ${held} of it: burn at most that, from the account that holds it`, { held: held.toString() });
    const last = (await this.#d.store.mints(owner)).filter((m) => m.unit === input.unit && m.status === "minted").at(-1);
    return this.#build(session, {
      action: "burn",
      script: policy.script,
      policyId: policy.policyId,
      unit: input.unit,
      quantity: -quantity,
      kind: last?.kind ?? "token",
      name: last?.name ?? hexToAssetName(input.unit.slice(56)),
      ticker: last?.ticker ?? null,
      decimals: last?.decimals ?? 0,
      payFrom: input.payFrom,
      lockedAfter: policy.lockedAfterAt,
      newPolicy: false,
      slot: slot.value,
      utxos: funds.value.utxos,
      changeAddress: funds.value.changeAddress,
      outputs: [],
      auxData: null,
    });
  }

  async #supplyOf(owner: string, unit: string): Promise<bigint> {
    return (await this.#d.store.mints(owner)).filter((m) => m.unit === unit && m.status === "minted").reduce((n, m) => n + m.quantity, 0n);
  }

  async #build(
    session: Session,
    b: {
      action: "mint" | "burn";
      script: NativeScript;
      policyId: string;
      unit: string;
      quantity: bigint;
      kind: "token" | "nft";
      name: string;
      ticker: string | null;
      decimals: number;
      payFrom: string;
      lockedAfter: number | null;
      newPolicy: boolean;
      slot: number;
      utxos: readonly Utxo[];
      changeAddress: string;
      outputs: { address: string; assets: Assets }[];
      auxData: Uint8Array | null;
    },
  ): Promise<Result<MintQuote>> {
    const lockSlot = earliestBeforeSlot(b.script);
    const ttl = Math.min(b.slot + TX_VALID_SLOTS, lockSlot ?? Number.MAX_SAFE_INTEGER);
    const keyHash = keyOf(b.script);
    const built = buildTx({
      utxos: b.utxos,
      outputs: b.outputs,
      changeAddress: b.changeAddress,
      mint: { [b.unit]: b.quantity },
      nativeScripts: [b.script],
      extraSigners: keyHash ? [keyHash] : [],
      ttl,
      ...(b.auxData ? { auxData: b.auxData } : {}),
    });
    if (!built.ok) return built;
    const now = this.#now();
    const record: MintRecord = {
      id: this.#d.store.newId(),
      ownerId: session.accountId,
      policyId: b.policyId,
      script: b.script,
      unit: b.unit,
      quantity: b.quantity,
      kind: b.kind,
      name: b.name,
      ticker: b.ticker,
      decimals: b.decimals,
      payFrom: b.payFrom,
      status: "open",
      bodyHex: bytesToHex(built.value.bodyBytes),
      auxHex: b.auxData ? bytesToHex(b.auxData) : null,
      fee: built.value.fee,
      txHash: null,
      createdAt: now,
      expiresAt: now + MINT_OPEN_FOR_MS,
    };
    await this.#d.store.insertMint(record);
    const txHex = bytesToHex(encodeTx(built.value.bodyBytes, [], { nativeScripts: [b.script], ...(b.auxData ? { auxData: b.auxData } : {}) }));
    const minAda = b.outputs.length ? (built.value.outputs[0]?.assets[LOVELACE] ?? 0n) : 0n;
    return ok({
      id: record.id,
      txHex,
      expiresAt: record.expiresAt,
      summary: {
        action: b.action,
        unit: b.unit,
        fingerprint: unitFingerprint(b.unit),
        policyId: b.policyId,
        name: b.name,
        ticker: b.ticker,
        decimals: b.decimals,
        kind: b.kind,
        quantity: (b.quantity < 0n ? -b.quantity : b.quantity).toString(),
        fee: built.value.fee.toString(),
        minAda: minAda.toString(),
        lockedAfter: b.lockedAfter,
        newPolicy: b.newPolicy,
      },
    });
  }

  /** The wallet signed: add its witnesses to the transaction, with the policy and metadata, and submit. */
  async submit(session: Session, input: { id: string; witnessSetHex: string }): Promise<Result<{ txHash: string; unit: string }>> {
    await this.#d.store.expireStale(this.#now());
    const m = await this.#d.store.mint(input.id);
    if (!m || m.ownerId !== session.accountId) return fail("INVALID_REQUEST", "no such mint", { field: "id" });
    if (m.status === "expired") return fail("INVALID_REQUEST", "this ran out of time: start it again", { reason: "expired" });
    if (m.status !== "open") return fail("INVALID_REQUEST", `this is ${m.status}`, { reason: m.status });
    if (!this.#d.chain.submitter) return fail("NOT_CONFIGURED", "this server cannot submit transactions to a network yet");
    let witnessBytes: Uint8Array;
    try {
      witnessBytes = hexToBytes(input.witnessSetHex);
    } catch {
      return fail("INVALID_REQUEST", "witnessSetHex must be hex", { field: "witnessSetHex" });
    }
    const witnesses = witnessesFrom(witnessBytes);
    if (!witnesses.ok) return witnesses;
    const tx = encodeTx(hexToBytes(m.bodyHex), witnesses.value, { nativeScripts: [m.script], ...(m.auxHex ? { auxData: hexToBytes(m.auxHex) } : {}) });
    const submitted = await this.#d.chain.submitter.submitTx(tx);
    if (!submitted.ok) return submitted;
    await this.#d.store.setStatus(m.id, "minted", submitted.value.txHash);
    const lockSlot = earliestBeforeSlot(m.script) ?? null;
    const slot = await this.#d.chain.submitter.currentSlot();
    const policy: PolicyRecord = {
      policyId: m.policyId,
      ownerId: m.ownerId,
      script: m.script,
      keyHash: keyOf(m.script) ?? "",
      lockedAfterSlot: lockSlot,
      lockedAfterAt: lockSlot === null ? null : this.#now() + (lockSlot - slot) * 1000,
      payFrom: m.payFrom,
      createdAt: this.#now(),
    };
    await this.#d.store.savePolicy(policy);
    return ok({ txHash: submitted.value.txHash, unit: m.unit });
  }

  async cancel(session: Session, id: string): Promise<Result<true>> {
    const m = await this.#d.store.mint(id);
    if (!m || m.ownerId !== session.accountId) return fail("INVALID_REQUEST", "no such mint", { field: "id" });
    if (m.status !== "open") return fail("INVALID_REQUEST", `this is ${m.status}`);
    await this.#d.store.setStatus(id, "cancelled");
    return ok(true);
  }
}

/** The one key a cardafin policy is locked to. */
function keyOf(script: NativeScript): string | undefined {
  if (script.type === "sig") return script.keyHash;
  if (script.type === "all" || script.type === "any") return script.scripts.map(keyOf).find((k) => k !== undefined);
  return undefined;
}
