// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The seeded test network: pools, assets, ten test wallets, and two weeks
// of history between them.
//
// The first six wallets' funds are placed on purpose — on receive and
// change addresses, on enterprise addresses, past the first 20, deep at
// index 99 — so every feature of wallet management has something real to
// find (PLACEMENTS). The other four lead lives: Grace is paid by clients
// and pays rent, Heidi runs a café, Ivan mints and trades tokens, Judy
// saves — about a hundred transactions over the last fourteen days, which
// is what the explorer and the activity lists have to show (HISTORY).
//
// Deterministic: the same scenario produces the same chain — the same
// transactions with the same hashes — whenever it is seeded; only the
// times move with the clock, so "yesterday" is always yesterday.

import { encodeBech32, encodeEnterpriseAddress, parseAddress } from "../../core/address.ts";
import type { Assets } from "../../core/assets.ts";
import { addAssets, assetNameToHex, bytesToHex, lovelaceOf, nativeAssetsOf, utf8Bytes } from "../../core/assets.ts";
import { parseBip32PublicKey } from "../../core/bip32.ts";
import { blake2b224 } from "../../core/blake2b.ts";
import type { AddressKind, PaymentRole } from "../../core/cip1852.ts";
import { AccountAddresses } from "../../core/cip1852.ts";
import type { Utxo } from "../../core/types.ts";
import { buildTx, minAdaFor } from "../../core/tx-build.ts";
import type { AssetInfo } from "../../ports/asset-info.ts";
import type { StakePool } from "../../ports/stake.ts";
import { TEST_WALLETS } from "./test-wallets.ts";
import type { TestnetOptions } from "./testnet.ts";
import { Testnet } from "./testnet.ts";

/** Bumped whenever the scenario changes, so a saved chain from an older one is not restored. */
export const SCENARIO_VERSION = "2026-11-21.1";

const ADA = 1_000_000n;
const ada = (n: number): bigint => BigInt(Math.round(n * 1_000_000));

function hashHex(label: string): string {
  return bytesToHex(blake2b224(utf8Bytes(label)));
}

function poolId(ticker: string): string {
  const r = encodeBech32("pool", blake2b224(utf8Bytes(`cardafin-testnet-pool-${ticker}`)));
  if (!r.ok) throw r.error;
  return r.value;
}

// --- pools ------------------------------------------------------------------------

export const POOLS: readonly StakePool[] = [
  { ticker: "STAR", name: "Starlight Stake", marginPercent: 1, fixedCostLovelace: 340n * ADA, pledgeLovelace: 250_000n * ADA, liveStakeLovelace: 42_300_000n * ADA, saturationPercent: 58 },
  { ticker: "BLUE", name: "Blue Harbour", marginPercent: 2.5, fixedCostLovelace: 340n * ADA, pledgeLovelace: 1_000_000n * ADA, liveStakeLovelace: 61_900_000n * ADA, saturationPercent: 86 },
  { ticker: "GOLD", name: "Golden Hour", marginPercent: 0, fixedCostLovelace: 170n * ADA, pledgeLovelace: 50_000n * ADA, liveStakeLovelace: 9_800_000n * ADA, saturationPercent: 14 },
  { ticker: "ECO", name: "Eco Nodes", marginPercent: 1.5, fixedCostLovelace: 340n * ADA, pledgeLovelace: 400_000n * ADA, liveStakeLovelace: 27_100_000n * ADA, saturationPercent: 38 },
  { ticker: "FULL", name: "Packed Pool", marginPercent: 0.5, fixedCostLovelace: 340n * ADA, pledgeLovelace: 2_000_000n * ADA, liveStakeLovelace: 80_400_000n * ADA, saturationPercent: 112 },
  { ticker: "BYE", name: "Sunset Pool", marginPercent: 3, fixedCostLovelace: 340n * ADA, pledgeLovelace: 10_000n * ADA, liveStakeLovelace: 3_200_000n * ADA, saturationPercent: 4 },
].map((p) => ({ ...p, poolId: poolId(p.ticker), retiringEpoch: p.ticker === "BYE" ? 503 : null }));

export const poolByTicker = (ticker: string): StakePool => {
  const pool = POOLS.find((p) => p.ticker === ticker);
  if (!pool) throw new Error(`no pool ${ticker}`);
  return pool;
};

// --- assets -------------------------------------------------------------------------

function unitOf(policyId: string, name: string): { unit: string; assetNameHex: string } {
  const hex = assetNameToHex(name);
  if (!hex.ok) throw hex.error;
  return { unit: policyId + hex.value, assetNameHex: hex.value };
}

/** A small, obviously-generated picture for a test NFT. */
function nftImage(label: string, hue: number): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue} 70% 62%)"/><stop offset="1" stop-color="hsl(${(hue + 60) % 360} 60% 32%)"/></linearGradient></defs><rect width="96" height="96" rx="14" fill="url(#g)"/><path d="M20 66 40 38l14 18 8-10 14 20Z" fill="#0b1c33" opacity=".45"/><text x="48" y="30" font-family="sans-serif" font-size="16" font-weight="700" text-anchor="middle" fill="#fff">${label}</text></svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
}

const DRIP_POLICY = hashHex("cardafin-testnet-policy-DRIP");
const PLOT_POLICY = hashHex("cardafin-testnet-policy-PLOT");
const DEED_POLICY = hashHex("cardafin-testnet-policy-DEEDS");
const BADGE_POLICY = hashHex("cardafin-testnet-policy-BADGE");

function token(policyId: string, name: string, ticker: string, decimals: number, description: string): AssetInfo {
  const { unit, assetNameHex } = unitOf(policyId, name);
  return { unit, policyId, assetNameHex, name, ticker, decimals, kind: "token", image: null, description };
}

function nft(policyId: string, name: string, label: string, hue: number, description: string): AssetInfo {
  const { unit, assetNameHex } = unitOf(policyId, name);
  return { unit, policyId, assetNameHex, name, ticker: null, decimals: 0, kind: "nft", image: nftImage(label, hue), description };
}

export const DRIP = token(DRIP_POLICY, "DRIP", "DRIP", 6, "A test token with six decimals.");
export const PLOT = token(PLOT_POLICY, "PLOT", "PLOT", 0, "A whole-number test token.");
export const DEEDS: readonly AssetInfo[] = Array.from({ length: 21 }, (_, i) =>
  nft(DEED_POLICY, `PlotmapDeed${String(i + 1).padStart(2, "0")}`, `#${i + 1}`, (i * 37) % 360, `Plotmap deed #${i + 1} — test NFT.`));
export const BADGES: readonly AssetInfo[] = [
  nft(BADGE_POLICY, "CardafinBadgeGold", "GOLD", 42, "Test badge."),
  nft(BADGE_POLICY, "CardafinBadgeDeep", "DEEP", 200, "Found at index 99."),
];
const IVN_POLICY = hashHex("cardafin-testnet-policy-IVN");
const IVAN_ART_POLICY = hashHex("cardafin-testnet-policy-IVAN-ART");
export const IVN = token(IVN_POLICY, "IvanCoin", "IVN", 2, "Ivan's own token, minted on the test network thirteen days ago.");
export const IVAN_ART: readonly AssetInfo[] = [
  nft(IVAN_ART_POLICY, "IvanArt01", "IA1", 300, "Ivan's first artwork — test NFT."),
  nft(IVAN_ART_POLICY, "IvanArt02", "IA2", 160, "Ivan's second artwork — test NFT."),
];
export const ASSETS: readonly AssetInfo[] = [DRIP, PLOT, ...DEEDS, ...BADGES, IVN, ...IVAN_ART];

// --- where everything is ---------------------------------------------------------------

export type Placement = {
  wallet: string;
  account: number;
  kind: AddressKind;
  role: PaymentRole;
  index: number;
  lovelace: bigint;
  assets?: Assets;
  /** Funded and then spent: used, but empty now. */
  emptied?: boolean;
  note?: string;
};

const drip = (n: number): Assets => ({ [DRIP.unit]: BigInt(Math.round(n * 1_000_000)) });
const plot = (n: number): Assets => ({ [PLOT.unit]: BigInt(n) });
const one = (info: AssetInfo): Assets => ({ [info.unit]: 1n });

export const PLACEMENTS: readonly Placement[] = [
  // Alice — everyday wallet
  { wallet: "alice", account: 0, kind: "base", role: "external", index: 0, lovelace: ada(1520.5) },
  { wallet: "alice", account: 0, kind: "base", role: "external", index: 1, lovelace: ada(240), assets: drip(1250) },
  { wallet: "alice", account: 0, kind: "base", role: "external", index: 2, lovelace: ada(75) },
  { wallet: "alice", account: 0, kind: "base", role: "external", index: 3, lovelace: ada(12), assets: plot(40) },
  { wallet: "alice", account: 0, kind: "base", role: "external", index: 4, lovelace: ada(5) },
  { wallet: "alice", account: 0, kind: "base", role: "internal", index: 0, lovelace: ada(310.25) },
  { wallet: "alice", account: 0, kind: "base", role: "internal", index: 1, lovelace: ada(18), assets: drip(300) },
  { wallet: "alice", account: 0, kind: "enterprise", role: "external", index: 0, lovelace: ada(50) },
  { wallet: "alice", account: 1, kind: "base", role: "external", index: 0, lovelace: ada(900) },
  { wallet: "alice", account: 1, kind: "base", role: "external", index: 1, lovelace: ada(2), assets: one(BADGES[0]!) },
  // Bob — NFT collector: deeds #1–#20 on receive addresses 0–19, #21 hidden at 57
  ...Array.from({ length: 20 }, (_, i): Placement => ({ wallet: "bob", account: 0, kind: "base", role: "external", index: i, lovelace: ada(1.5), assets: one(DEEDS[i]!) })),
  { wallet: "bob", account: 0, kind: "base", role: "external", index: 57, lovelace: ada(2), assets: one(DEEDS[20]!), note: "hidden: 37 unused addresses after #19" },
  { wallet: "bob", account: 0, kind: "base", role: "internal", index: 0, lovelace: ada(85) },
  { wallet: "bob", account: 0, kind: "base", role: "internal", index: 1, lovelace: ada(1.2), assets: plot(5) },
  // Carol — enterprise addresses, one hidden at 33
  ...Array.from({ length: 10 }, (_, i): Placement => ({ wallet: "carol", account: 0, kind: "enterprise", role: "external", index: i, lovelace: ada(100 + i), ...(i % 3 === 0 ? { assets: drip(10 * (i + 1)) } : {}) })),
  { wallet: "carol", account: 0, kind: "enterprise", role: "external", index: 33, lovelace: ada(777), note: "hidden: 23 unused enterprise addresses after #9" },
  { wallet: "carol", account: 0, kind: "base", role: "external", index: 0, lovelace: ada(10) },
  { wallet: "carol", account: 0, kind: "enterprise", role: "internal", index: 4, lovelace: ada(44), note: "enterprise change address 4: change sent back without a stake part" },
  // Dave — brand new: nothing.
  // Erin — four accounts; gap-limit edge cases on account 0's enterprise chain
  { wallet: "erin", account: 0, kind: "enterprise", role: "external", index: 0, lovelace: ada(25) },
  { wallet: "erin", account: 0, kind: "enterprise", role: "external", index: 20, lovelace: ada(20), note: "a gap of exactly 19: still found" },
  { wallet: "erin", account: 0, kind: "enterprise", role: "external", index: 41, lovelace: ada(41), note: "a gap of exactly 20: past the gap limit" },
  { wallet: "erin", account: 0, kind: "base", role: "external", index: 0, lovelace: ada(100) },
  { wallet: "erin", account: 0, kind: "base", role: "external", index: 5, lovelace: ada(3), emptied: true, note: "used, then emptied" },
  { wallet: "erin", account: 1, kind: "base", role: "external", index: 0, lovelace: ada(300) },
  { wallet: "erin", account: 2, kind: "base", role: "external", index: 0, lovelace: ada(150) },
  { wallet: "erin", account: 3, kind: "base", role: "external", index: 0, lovelace: ada(10) },
  // Frank — hides funds deep
  { wallet: "frank", account: 0, kind: "base", role: "external", index: 0, lovelace: ada(5) },
  { wallet: "frank", account: 0, kind: "base", role: "external", index: 50, lovelace: ada(500), note: "receive address 50" },
  { wallet: "frank", account: 0, kind: "base", role: "external", index: 99, lovelace: ada(999), assets: drip(99), note: "receive address 99: the last of 100" },
  { wallet: "frank", account: 0, kind: "base", role: "internal", index: 75, lovelace: ada(75), note: "change address 75" },
  { wallet: "frank", account: 0, kind: "enterprise", role: "external", index: 99, lovelace: ada(99), assets: one(BADGES[1]!), note: "enterprise address 99" },
];

export const DELEGATIONS: readonly { wallet: string; account: number; pool: string; rewards: number }[] = [
  { wallet: "alice", account: 0, pool: "STAR", rewards: 12.34 },
  { wallet: "alice", account: 1, pool: "BLUE", rewards: 3.1 },
  { wallet: "carol", account: 0, pool: "GOLD", rewards: 0.52 },
  { wallet: "erin", account: 0, pool: "STAR", rewards: 1.9 },
  { wallet: "erin", account: 1, pool: "BLUE", rewards: 4.4 },
  { wallet: "erin", account: 2, pool: "GOLD", rewards: 2.05 },
  { wallet: "erin", account: 3, pool: "FULL", rewards: 0.08 },
  { wallet: "frank", account: 0, pool: "ECO", rewards: 7.77 },
];

/** The derived addresses of one test wallet account, on a network id. */
const accountCache = new Map<string, AccountAddresses>();
export function testWalletAccount(walletId: string, account: number, netId: 0 | 1 = 0): AccountAddresses {
  const key = `${walletId}/${account}/${netId}`;
  let cached = accountCache.get(key);
  if (!cached) {
    cached = deriveTestWalletAccount(walletId, account, netId);
    accountCache.set(key, cached);
  }
  return cached;
}

function deriveTestWalletAccount(walletId: string, account: number, netId: 0 | 1): AccountAddresses {
  const wallet = TEST_WALLETS.find((w) => w.id === walletId);
  const hex = wallet?.accounts.find((a) => a.index === account)?.accountPublicKeyHex;
  if (!hex) throw new Error(`no test wallet ${walletId} account ${account}`);
  const key = parseBip32PublicKey(hex);
  if (!key.ok) throw key.error;
  return new AccountAddresses(key.value, account, netId);
}

export function placementAddress(p: Placement): string {
  return testWalletAccount(p.wallet, p.account).address(p.kind, p.role, p.index).address;
}


// --- who is who ---------------------------------------------------------------------------

function walletLabel(walletId: string, account: number): string {
  const w = TEST_WALLETS.find((x) => x.id === walletId);
  if (!w) return walletId;
  return w.accountsInUse > 1 ? `${w.name} · account ${account}` : w.name;
}

/** "Grace · receive 3", "Judy · account 0 · enterprise receive 2", "Heidi · change 1". */
export function addressLabel(walletId: string, account: number, kind: AddressKind, role: PaymentRole, index: number): string {
  return `${walletLabel(walletId, account)} · ${kind === "enterprise" ? "enterprise " : ""}${role === "external" ? "receive" : "change"} ${index}`;
}

/** People and businesses outside the test wallets: plain key addresses nobody holds the key to. */
export const OUTSIDERS: readonly { id: string; label: string }[] = [
  { id: "northwind", label: "Client · Northwind Design" },
  { id: "aurora", label: "Client · Aurora Labs" },
  { id: "landlord", label: "Landlord · Elm Street Flats" },
  { id: "beanco", label: "Supplier · Bean & Co." },
  { id: "customer1", label: "Café customer 1" },
  { id: "customer2", label: "Café customer 2" },
  { id: "customer3", label: "Café customer 3" },
];

export function outsiderAddress(id: string): string {
  const r = encodeEnterpriseAddress(0, hashHex(`cardafin-testnet-outsider-${id}`));
  if (!r.ok) throw r.error;
  return r.value;
}

let stakeOwners: Map<string, { wallet: string; account: number }> | undefined;

/**
 * Names for the explorer: every test wallet's stake accounts, the outsiders,
 * and — for any base address of a test wallet the scenario did not name one
 * by one (one the app used later, say) — "Grace · address".
 */
export function labelTestWallets(net: Testnet): void {
  if (!stakeOwners) {
    stakeOwners = new Map();
    for (const w of TEST_WALLETS) {
      for (const a of w.accounts) {
        const parsed = parseAddress(a.rewardAddress);
        if (parsed.ok && parsed.value.stakeCredentialHex) stakeOwners.set(parsed.value.stakeCredentialHex, { wallet: w.id, account: a.index });
      }
    }
  }
  const owners = stakeOwners;
  for (const w of TEST_WALLETS) {
    for (const a of w.accounts.slice(0, Math.max(1, w.accountsInUse))) net.setLabel(a.rewardAddress, walletLabel(w.id, a.index));
  }
  for (const o of OUTSIDERS) net.setLabel(outsiderAddress(o.id), o.label);
  net.setLabeler((key) => {
    const parsed = parseAddress(key);
    if (!parsed.ok || !parsed.value.stakeCredentialHex) return null;
    const owner = owners.get(parsed.value.stakeCredentialHex);
    if (!owner) return null;
    return parsed.value.kind === "reward" ? walletLabel(owner.wallet, owner.account) : `${walletLabel(owner.wallet, owner.account)} · address`;
  });
}

// --- the history ------------------------------------------------------------------------------

const HOUR = 3_600_000;

/** mulberry32: a small PRNG, so "random" amounts are the same every time. */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** One side of the story: a test wallet account handing out fresh addresses, or an outsider's one address. */
class Party {
  readonly addresses = new Set<string>();
  readonly #next = { external: 0, internal: 0 };

  readonly net: Testnet;
  readonly name: string;
  readonly source: { wallet: string; account: number; kind: AddressKind } | { fixed: string };

  constructor(net: Testnet, name: string, source: Party["source"]) {
    this.net = net;
    this.name = name;
    this.source = source;
    if ("fixed" in source) this.addresses.add(source.fixed);
  }

  #address(role: PaymentRole, peek: boolean): string {
    if ("fixed" in this.source) return this.source.fixed;
    const { wallet, account, kind } = this.source;
    const index = this.#next[role];
    const address = testWalletAccount(wallet, account).address(kind, role, index).address;
    if (!peek) {
      this.#next[role] += 1;
      this.addresses.add(address);
      this.net.setLabel(address, addressLabel(wallet, account, kind, role, index));
    }
    return address;
  }

  /** A fresh receive address, as a wallet gives one for each payment. */
  receive(): string {
    return this.#address("external", false);
  }

  /** Where change goes: the next change address, taken only if change comes back. */
  change(take: boolean): string {
    if ("fixed" in this.source) return this.source.fixed;
    return this.#address("internal", !take);
  }

  utxos(): Utxo[] {
    return this.net.utxosAt(this.addresses);
  }

  largest(): Utxo {
    const sorted = this.utxos().sort((a, b) => (lovelaceOf(b.assets) > lovelaceOf(a.assets) ? 1 : -1));
    if (!sorted[0]) throw new Error(`${this.name} has no coins`);
    return sorted[0];
  }

  balance(): bigint {
    return this.utxos().reduce((n, u) => n + lovelaceOf(u.assets), 0n);
  }
}

/** `from` pays `outputs` (addresses worked out when the payment happens), change to its next change address. */
function pay(net: Testnet, from: Party, outputs: readonly { to: () => string; assets: Assets }[], at: number, spendAll = false): void {
  const built = buildTx({ utxos: from.utxos(), outputs: outputs.map((o) => ({ address: o.to(), assets: o.assets })), changeAddress: from.change(false), spendAll });
  if (!built.ok) throw new Error(`scenario: ${from.name} cannot pay: ${built.error.message}`);
  if (built.value.change.length > 0) from.change(true);
  net.applyBuilt(built.value, { at });
}

/** Mint (positive) or burn (negative) with one coin paying the fee; the result goes to `to`. */
function mintWith(net: Testnet, from: Party, tokens: Assets, to: string, at: number): void {
  const burning = Object.values(tokens).some((q) => q < 0n);
  const inputs = burning ? from.utxos().filter((u) => Object.keys(tokens).some((unit) => (u.assets[unit] ?? 0n) > 0n)) : [from.largest()];
  const held = inputs.reduce<Assets>((s, u) => addAssets(s, u.assets), {});
  const fee = 210_000n + 9_000n * BigInt(Object.keys(tokens).length);
  const assets = addAssets(held, tokens);
  assets["lovelace"] = lovelaceOf(held) - fee;
  for (const [unit, q] of Object.entries(assets)) if (q === 0n) delete assets[unit];
  if ((assets["lovelace"] ?? 0n) < minAdaFor({ address: to, assets })) throw new Error("scenario: not enough ada to mint");
  net.applyTx({ inputs, outputs: [{ address: to, assets }], fee, mint: tokens, size: 420 + 60 * Object.keys(tokens).length }, { at });
}

const ivn = (n: number): Assets => ({ [IVN.unit]: BigInt(Math.round(n * 100)) });

/** A test network with the whole scenario on it: placements, delegations and two weeks of history. */
export function seededTestnet(opts: TestnetOptions = {}): Testnet {
  const net = new Testnet("Preview", opts);
  const now = (opts.now ?? Date.now)();
  const ago = (hours: number): number => now - Math.round(hours * HOUR);
  for (const pool of POOLS) net.addPool(pool);
  for (const asset of ASSETS) net.registerAsset(asset);
  labelTestWallets(net);

  const events: { hoursAgo: number; seq: number; run: (at: number) => void }[] = [];
  const at = (hoursAgo: number, run: (at: number) => void) => events.push({ hoursAgo, seq: events.length, run });
  const rand = prng(20261120);

  // Fourteen days ago: the first six wallets' funds arrive, one faucet transaction per account.
  const groups = new Map<string, Placement[]>();
  for (const p of PLACEMENTS) {
    const key = `${p.wallet}/${p.account}`;
    groups.set(key, [...(groups.get(key) ?? []), p]);
  }
  [...groups.values()].forEach((list, k) => {
    at(14 * 24 + 10 - k * 0.25, (t) => {
      const outputs = list.map((p) => ({ address: placementAddress(p), assets: { lovelace: p.lovelace, ...(p.assets ?? {}) } }));
      for (const p of list) net.setLabel(placementAddress(p), addressLabel(p.wallet, p.account, p.kind, p.role, p.index));
      net.fundMany(outputs, { at: t });
    });
  });
  // The next day: their stake keys are registered and delegated (by the harness, as they always were).
  DELEGATIONS.forEach((d, i) => {
    at(13 * 24 + 20 - i * 0.5, (t) => {
      const reward = testWalletAccount(d.wallet, d.account).rewardAddress;
      const delegated = net.applyDelegation(reward, poolByTicker(d.pool).poolId, net.epochAt(t) + 2, { at: t });
      if (!delegated.ok) throw delegated.error;
    });
  });

  // The four who lead lives.
  const party = (wallet: string, account: number, kind: AddressKind = "base") => new Party(net, walletLabel(wallet, account), { wallet, account, kind });
  const grace = party("grace", 0);
  const graceSavings = party("grace", 1);
  const heidi = party("heidi", 0);
  const ivan = party("ivan", 0);
  const judy = party("judy", 0, "enterprise");
  const judyBase = party("judy", 1);
  const outsider = (id: string) => new Party(net, OUTSIDERS.find((o) => o.id === id)!.label, { fixed: outsiderAddress(id) });
  const [northwind, aurora, landlord, beanco, c1, c2, c3] = ["northwind", "aurora", "landlord", "beanco", "customer1", "customer2", "customer3"].map(outsider) as [Party, Party, Party, Party, Party, Party, Party];
  const customers = [c1, c2, c3];
  const A = (n: number): Assets => ({ lovelace: ada(n) });

  at(14 * 24 + 6, (t) => {
    net.fundMany(
      [
        { address: grace.receive(), assets: A(4000) },
        { address: graceSavings.receive(), assets: A(1500) },
        { address: heidi.receive(), assets: A(250) },
        { address: ivan.receive(), assets: A(2500) },
        { address: judy.receive(), assets: A(800) },
        { address: outsiderAddress("northwind"), assets: A(20000) },
        { address: outsiderAddress("aurora"), assets: A(10000) },
        ...customers.map((c) => ({ address: c.addresses.values().next().value as string, assets: A(600) })),
      ],
      { at: t },
    );
  });
  at(14 * 24 + 5, (t) => {
    net.fund(ivan.receive(), { lovelace: ada(5), ...drip(2000), ...plot(100) }, { at: t });
  });
  // Stake keys registered and delegated, fee and deposit paid from a coin.
  ([[grace, "GOLD"], [graceSavings, "STAR"], [heidi, "ECO"], [ivan, "BLUE"]] as const).forEach(([p, pool], i) => {
    at(13 * 24 + 22 - i * 0.7, (t) => {
      const src = p.source as { wallet: string; account: number };
      const reward = testWalletAccount(src.wallet, src.account).rewardAddress;
      const done = net.applyDelegation(reward, poolByTicker(pool).poolId, net.epochAt(t) + 2, { at: t, paidBy: p.largest() });
      if (!done.ok) throw done.error;
    });
  });
  // Ivan mints his token, then two artworks, and airdrops some IVN.
  at(13 * 24 + 3, (t) => mintWith(net, ivan, ivn(1_000_000), ivan.receive(), t));
  at(12 * 24 + 15, (t) => mintWith(net, ivan, { [IVAN_ART[0]!.unit]: 1n, [IVAN_ART[1]!.unit]: 1n }, ivan.receive(), t));
  at(12 * 24 + 2, (t) =>
    pay(net, ivan, [
      { to: () => grace.receive(), assets: ivn(500) },
      { to: () => heidi.receive(), assets: ivn(500) },
      { to: () => judy.receive(), assets: ivn(1000) },
      ...customers.map((c) => ({ to: () => c.receive(), assets: ivn(100) })),
    ], t));

  // Grace: clients pay her, she pays rent, saves, and pays into Judy's savings club.
  at(12 * 24 + 14, (t) => pay(net, northwind, [{ to: () => grace.receive(), assets: A(1200) }], t));
  at(5 * 24 + 14, (t) => pay(net, northwind, [{ to: () => grace.receive(), assets: A(1200) }], t));
  at(8 * 24 + 11, (t) => pay(net, aurora, [{ to: () => grace.receive(), assets: A(800) }], t));
  at(1 * 24 + 10, (t) => pay(net, aurora, [{ to: () => grace.receive(), assets: A(800) }], t));
  at(10 * 24 + 16, (t) => pay(net, ivan, [{ to: () => grace.receive(), assets: { lovelace: ada(5), ...drip(300) } }], t));
  at(11 * 24 + 9, (t) => pay(net, grace, [{ to: () => outsiderAddress("landlord"), assets: A(900) }], t));
  at(4 * 24 + 9, (t) => pay(net, grace, [{ to: () => outsiderAddress("landlord"), assets: A(900) }], t));
  at(10 * 24 + 20, (t) => pay(net, grace, [{ to: () => graceSavings.receive(), assets: A(500) }], t));
  at(3 * 24 + 20, (t) => pay(net, grace, [{ to: () => graceSavings.receive(), assets: A(500) }], t));
  for (const h of [13 * 24 + 12, 6 * 24 + 12, 2]) at(h, (t) => pay(net, grace, [{ to: () => judy.receive(), assets: A(100) }], t));
  at(7 * 24 + 19, (t) => pay(net, heidi, [{ to: () => judy.receive(), assets: A(50) }], t));

  // Ivan trades.
  at(11 * 24 + 15, (t) => pay(net, ivan, [{ to: () => heidi.receive(), assets: plot(20) }], t));
  at(9 * 24 + 18, (t) => pay(net, ivan, [{ to: () => grace.receive(), assets: { [IVAN_ART[0]!.unit]: 1n } }], t));
  at(8 * 24 + 16, (t) => pay(net, grace, [{ to: () => ivan.receive(), assets: A(250) }], t));
  at(8 * 24 + 15, (t) => pay(net, ivan, [{ to: () => grace.receive(), assets: drip(500) }], t));
  at(5 * 24 + 13, (t) => pay(net, ivan, [{ to: () => judyBase.receive(), assets: { lovelace: ada(2), ...plot(10) } }], t));
  at(4 * 24 + 13, (t) => pay(net, heidi, [{ to: () => ivan.receive(), assets: plot(5) }], t));
  at(3 * 24 + 8, (t) => mintWith(net, ivan, ivn(-10_000), ivan.change(true), t));

  // Erin pays for a coffee with everything on her receive address 5 — which is how it came to be "used, now empty".
  at(11 * 24 + 7, (t) => {
    const erin5 = testWalletAccount("erin", 0).address("base", "external", 5).address;
    const built = buildTx({ utxos: net.utxosAt([erin5]), outputs: [], changeAddress: heidi.receive(), spendAll: true });
    if (!built.ok) throw built.error;
    net.applyBuilt(built.value, { at: t });
  });

  // Heidi's café: two to four payments a day, and a weekly payment to the supplier.
  for (let d = 12; d >= 0; d--) {
    const n = 2 + Math.floor(rand() * 3);
    for (let i = 0; i < n; i++) {
      const hoursAgo = d === 0 ? 0.5 + rand() * 6 : d * 24 + 7 + rand() * 11;
      const r = rand();
      const payer = r < 0.3 ? grace : r < 0.45 ? ivan : customers[Math.floor(rand() * 3)]!;
      const amount = 3.5 + Math.round(rand() * 29) / 2;
      at(hoursAgo, (t) => pay(net, payer, [{ to: () => heidi.receive(), assets: A(amount) }], t));
    }
  }
  for (const h of [9 * 24 + 21, 2 * 24 + 21]) {
    at(h, (t) => {
      const float = ada(100);
      const amount = heidi.balance() - float;
      if (amount > ada(5)) pay(net, heidi, [{ to: () => outsiderAddress("beanco"), assets: { lovelace: (amount / 1_000_000n) * 1_000_000n } }], t);
    });
  }

  events.sort((a, b) => b.hoursAgo - a.hoursAgo || a.seq - b.seq);
  for (const e of events) e.run(ago(e.hoursAgo));

  // Rewards so far.
  for (const d of DELEGATIONS) net.setRewards(testWalletAccount(d.wallet, d.account).rewardAddress, ada(d.rewards));
  for (const [w, a, r] of [["grace", 0, 1.84], ["grace", 1, 0.93], ["heidi", 0, 0.21], ["ivan", 0, 1.12]] as const) {
    net.setRewards(testWalletAccount(w, a).rewardAddress, ada(r));
  }
  return net;
}
