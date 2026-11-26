// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Wallet management: the wallets on a profile, the stake accounts in each,
// every address of each account, what they hold, and where they stake.
//
// What cardafin can know depends on what it was given:
//   * a stake address (every linked wallet): its delegation, and every BASE
//     address on chain that carries its stake key — one query, any index;
//   * the account public key (shared by a wallet when connecting, or pasted
//     from an export): every address of the account by derivation path —
//     receive, change, and enterprise receive and change — so addresses can
//     be listed before they are used, enterprise addresses (which carry no
//     stake key) can be found at all, and each address gets its path. Still
//     no private key: it cannot spend, and it cannot sign anyone in.
//
// Only what is certain. A stake account is "linked" — proven yours — when
// its stake key signed a link message; it can sign in, and it counts in your
// portfolio. One known only by its key is watch-only: shown, counted apart,
// never mixed into what is yours. Nothing can prove that two accounts share
// a recovery phrase, so cardafin never claims it: a wallet is the accounts
// one wallet app shared in one connection (a fact it saw), never a grouping
// anyone made by hand. Accounts a wallet shared but has not used yet are
// "available": shown, not counted.

import { fail, CardafinError } from "../../core/errors.ts";
import { parseAddress } from "../../core/address.ts";
import { networkId } from "../../core/network.ts";
import type { Network } from "../../core/network.ts";
import type { Result } from "../../core/result.ts";
import { ok } from "../../core/result.ts";
import type { Assets } from "../../core/assets.ts";
import { lovelaceOf, nativeAssetsOf } from "../../core/assets.ts";
import { accountKeyBech32, accountKeyFingerprint, parseAccountKey } from "../../core/account-key.ts";
import type { Bip32PublicKey } from "../../core/bip32.ts";
import { bip32PublicKeyHex, parseBip32PublicKey } from "../../core/bip32.ts";
import type { AddressKind, DerivedAddress, PaymentRole } from "../../core/cip1852.ts";
import { accountPath, AccountAddresses, keyPath } from "../../core/cip1852.ts";
import type { Utxo } from "../../core/types.ts";
import type { AssetInfo } from "../../ports/asset-info.ts";
import type { Clock } from "../../ports/clock.ts";
import type { IdentityVerifier, DataSignature } from "../../ports/identity.ts";
import type { AccountLinkStore, Session } from "../../ports/sessions.ts";
import type { StakePool } from "../../ports/stake.ts";
import type { ChainPorts } from "../types.ts";
import type { GapScan } from "./discover.ts";
import { GAP_LIMIT, gapScan, TRACK_MAX, TRACK_PRESETS } from "./discover.ts";
import type { Portfolio } from "./portfolio.ts";
import { portfolioOf, sumAssets } from "./portfolio.ts";
import type { AccountSource, AccountStatus, StakeAccountRecord, Track, TrackChain, WalletGroup, WalletKind } from "./store.ts";
import { SqlWalletStore, TRACK_CHAINS, WALLET_KINDS } from "./store.ts";
import type { SqlPaymentStore } from "./payments-store.ts";

/** Which chain an address is on: its kind and role together. */
const CHAIN_OF: Record<TrackChain, { kind: AddressKind; role: PaymentRole }> = {
  external: { kind: "base", role: "external" },
  internal: { kind: "base", role: "internal" },
  enterprise: { kind: "enterprise", role: "external" },
  enterpriseInternal: { kind: "enterprise", role: "internal" },
};
export function chainOf(kind: AddressKind, role: PaymentRole): TrackChain {
  if (kind === "base") return role;
  return role === "external" ? "enterprise" : "enterpriseInternal";
}

export type AddressRow = {
  kind: AddressKind;
  role: PaymentRole | null;
  /** Receive, change, enterprise receive or enterprise change; null for a base address of unknown path. */
  chain: TrackChain | null;
  index: number | null;
  path: string | null;
  address: string;
  used: boolean;
  lovelace: bigint;
  tokens: number;
  nfts: number;
  assets: Assets;
};

export type ChainDiscovery = {
  /** The tracking number: how many are listed (base), or at least how many are looked at (enterprise). */
  tracked: number;
  /** The first index not looked at. Base chains: every index is seen through the stake key. */
  lookedAt: number;
  /** The furthest used address known on this chain, and how many are used. */
  lastUsed: number | null;
  usedCount: number;
  /** "stake-key": a base chain, found whole through the stake key. Otherwise why the look ended. */
  stopped: "stake-key" | "track" | "gap" | "max";
};

export type KeyDetails = {
  bech32: string;
  hex: string;
  fingerprint: string;
  path: string;
  stakeKeyPath: string;
  stakeKeyHash: string;
};

export type StakeAccountView = {
  rewardAddress: string;
  accountIndex: number | null;
  path: string | null;
  hasAccountKey: boolean;
  /** Its stake key signed a link message: it signs in to this profile. Otherwise watch-only. */
  linked: boolean;
  status: AccountStatus;
  source: AccountSource;
  sourceWallet: string | null;
  keyAddedAt: number | null;
  key: KeyDetails | null;
  /** The address to give someone who pays you: the next unused receive address (needs the key). */
  receive: { address: string; index: number; path: string } | null;
  stake: {
    registered: boolean;
    pool: StakePool | null;
    rewardsLovelace: bigint;
    delegatedSinceEpoch: number | null;
  };
  track: Track;
  /** The account payments to this profile land in (one-time enterprise addresses), if it is. */
  inbox: { handedOut: number; size: number } | null;
  addresses: Record<TrackChain, AddressRow[]>;
  /** Used addresses outside what is tracked — funds further down a chain. They count in every total. */
  elsewhere: AddressRow[];
  /** Base addresses of this stake key further than TRACK_MAX down a chain: found, path unknown. */
  discovery: { gapLimit: number; trackMax: number; presets: readonly number[] } & Record<TrackChain, ChainDiscovery>;
  portfolio: Portfolio;
};

export type AvailableAccount = { rewardAddress: string; accountIndex: number | null; sourceWallet: string | null };

/** How these accounts came to be together: which wallet apps shared them, by which means. Facts, not claims. */
export type Provenance = {
  sourceWallets: string[];
  sources: AccountSource[];
};

export type WalletView = {
  id: string;
  name: string;
  kind: WalletKind | null;
  kindLabel: string | null;
  /** Shown in Advanced mode (paths, numbers, keys, menus), or simply. Chosen in the wallet. */
  advanced: boolean;
  createdAt: number;
  /** The wallet app a linked account was signed with, as it named itself. */
  label: string | null;
  provenance: Provenance;
  stakeAccounts: StakeAccountView[];
  available: AvailableAccount[];
  /** Every listed account's holdings, proven or not. */
  portfolio: Portfolio;
  /** Only the accounts proven yours. */
  proven: Portfolio;
  /** Of that, the ADA on accounts not proven yours (watch-only). */
  watchingLovelace: bigint;
};

export type WalletSummary = {
  id: string;
  name: string;
  kind: WalletKind | null;
  kindLabel: string | null;
  label: string | null;
  provenance: Provenance;
  stakeAccounts: {
    rewardAddress: string;
    accountIndex: number | null;
    hasAccountKey: boolean;
    linked: boolean;
    source: AccountSource;
    poolTicker: string | null;
    lovelace: bigint;
    rewardsLovelace: bigint;
    /** Payments to this profile land here. */
    inbox: boolean;
  }[];
  available: AvailableAccount[];
  portfolio: Portfolio;
  watchingLovelace: bigint;
};

export type TrackedRow = {
  walletId: string;
  walletName: string;
  accountIndex: number | null;
  rewardAddress: string;
  /** stake, receive, change, enterprise, enterprise-change, or base (path unknown). */
  kind: "stake" | "receive" | "change" | "enterprise" | "enterprise-change" | "base";
  path: string | null;
  address: string;
  status: "registered" | "not-registered" | "used" | "used-empty" | "unused";
  /** Tracked (within the tracking number) or found further down. */
  where: "tracked" | "found";
  lovelace: bigint;
  rewardsLovelace: bigint;
  tokens: number;
  nfts: number;
};

export type AccountsDeps = {
  store: SqlWalletStore;
  links: AccountLinkStore;
  chain: ChainPorts;
  identity?: IdentityVerifier;
  network: Network;
  clock: Clock;
  /** Payments: which inbox addresses were handed out (so they are always looked at), which account is the inbox. */
  payments?: SqlPaymentStore;
};

/** One inbox account hands out at most this many one-time addresses, so any tool looking up to 100 finds them all. */
export const INBOX_SIZE = 100;

/** Derived addresses are pure functions of the key: keep recent accounts' derivations. */
const derivations = new Map<string, AccountAddresses>();
export function addressesFor(keyHex: string, index: number, netId: 0 | 1): AccountAddresses {
  const id = `${netId}:${index}:${keyHex}`;
  let found = derivations.get(id);
  if (!found) {
    const key = parseBip32PublicKey(keyHex);
    if (!key.ok) throw key.error;
    found = new AccountAddresses(key.value, index, netId);
    derivations.set(id, found);
    if (derivations.size > 64) derivations.delete(derivations.keys().next().value!);
  }
  return found;
}

function row(d: Pick<DerivedAddress, "kind" | "address"> & Partial<DerivedAddress>, used: boolean, utxos: readonly Utxo[], info: ReadonlyMap<string, AssetInfo>): AddressRow {
  const assets = sumAssets(utxos);
  const native = Object.entries(nativeAssetsOf(assets));
  const nfts = native.filter(([unit, q]) => (info.get(unit)?.kind ?? (q === 1n ? "nft" : "token")) === "nft").length;
  return {
    kind: d.kind,
    role: d.role ?? null,
    chain: d.role ? chainOf(d.kind, d.role) : null,
    index: d.index ?? null,
    path: d.path ?? null,
    address: d.address,
    used,
    lovelace: lovelaceOf(assets),
    tokens: native.length - nfts,
    nfts,
    assets,
  };
}

function lookDiscovery(tracked: number, scan: GapScan): ChainDiscovery {
  return { tracked, lookedAt: scan.scannedTo, lastUsed: scan.used.at(-1) ?? null, usedCount: scan.used.length, stopped: scan.stopped };
}

const NO_LOOK: ChainDiscovery = { tracked: 0, lookedAt: 0, lastUsed: null, usedCount: 0, stopped: "track" };

function cleanName(name: string, max = 40): string {
  return name.trim().replace(/\s+/g, " ").slice(0, max);
}

export class AccountsService {
  readonly #d: AccountsDeps;

  constructor(deps: AccountsDeps) {
    this.#d = deps;
  }

  get #netId(): 0 | 1 {
    return networkId(this.#d.network);
  }

  /** The profile's linked stake addresses, with the wallet app each was linked with. */
  async #linked(ownerId: string): Promise<Map<string, string | null>> {
    const account = await this.#d.links.get(ownerId);
    const out = new Map<string, string | null>();
    for (const c of account?.credentials ?? []) {
      if (c.ref.kind === "wallet") out.set(c.ref.rewardAddress, c.label ?? null);
    }
    return out;
  }

  /**
   * Every linked wallet has a stake account row, in some wallet. One linked
   * before this module existed gets one here. A row known only by its link
   * (no key) goes when the link goes; a row with a key stays, watch-only.
   */
  async #sync(ownerId: string): Promise<{ groups: WalletGroup[]; accounts: StakeAccountRecord[]; labels: Map<string, string | null> }> {
    const linked = await this.#linked(ownerId);
    const rows = await this.#d.store.accounts(ownerId);
    const now = this.#d.clock.now();
    let changed = false;
    for (const a of rows) {
      if (!linked.has(a.rewardAddress) && a.accountKeyHex === null) {
        await this.#d.store.removeAccount(ownerId, a.rewardAddress);
        changed = true;
      } else if (linked.has(a.rewardAddress) && a.status === "available") {
        await this.#d.store.setStatus(ownerId, a.rewardAddress, "active", now);
        changed = true;
      }
    }
    const known = new Set(rows.map((a) => a.rewardAddress));
    for (const [reward, label] of linked) {
      if (known.has(reward)) continue;
      const group = await this.#d.store.createGroup(ownerId, label ?? "Wallet", now, "browser");
      await this.#d.store.upsertAccount({ rewardAddress: reward, groupId: group.id, ownerId, accountIndex: null, accountKeyHex: null, now, source: "link", sourceWallet: label });
      changed = true;
    }
    return {
      groups: await this.#d.store.groups(ownerId),
      accounts: changed ? await this.#d.store.accounts(ownerId) : rows,
      labels: linked,
    };
  }

  /** Has this stake account been used at all: registered, rewarded, or any base address on chain? */
  async #isUsed(rewardAddress: string): Promise<boolean> {
    const [state, addresses] = await Promise.all([
      this.#d.chain.stake.getStakeAccount(rewardAddress),
      this.#d.chain.accounts.getAccountAddresses(rewardAddress),
    ]);
    return state.registered || state.rewardsLovelace > 0n || addresses.length > 0;
  }

  /** An available account that has been used since is listed from now on. */
  async #promoteUsed(ownerId: string, accounts: StakeAccountRecord[]): Promise<StakeAccountRecord[]> {
    const now = this.#d.clock.now();
    const out: StakeAccountRecord[] = [];
    for (const a of accounts) {
      if (a.status === "available" && (await this.#isUsed(a.rewardAddress))) {
        await this.#d.store.setStatus(ownerId, a.rewardAddress, "active", now);
        out.push({ ...a, status: "active" });
      } else out.push(a);
    }
    return out;
  }

  // --- what a wallet shares ----------------------------------------------------------

  /**
   * Record a linked stake account's place: which wallet it belongs to, and
   * — if the wallet shared it — its account public key and index. The key
   * must derive exactly this stake address, or it is refused. (One account
   * at a time; `connect` takes everything a wallet shares at once.)
   */
  async register(
    session: Session,
    input: { rewardAddress: string; accountPublicKeyHex?: string; accountIndex?: number; walletName?: string },
  ): Promise<Result<WalletView>> {
    const r = await this.connect(session, {
      rewardAddress: input.rewardAddress,
      accounts: input.accountPublicKeyHex !== undefined ? [{ publicKeyHex: input.accountPublicKeyHex, ...(input.accountIndex !== undefined ? { index: input.accountIndex } : {}) }] : [],
      ...(input.walletName !== undefined ? { walletName: input.walletName } : {}),
      mustMatch: true,
    });
    return r.ok ? ok(r.value.wallet) : r;
  }

  /**
   * What a wallet shares when it connects: the stake account it signed a
   * link message with, and the account keys of as many of its accounts as
   * it will share. The signed account always joins; of the others, the used
   * ones are listed and the first unused one is shown as available. They
   * all go in one wallet — the wallet's word that they belong together.
   */
  async connect(
    session: Session,
    input: {
      rewardAddress: string;
      accounts: { publicKeyHex: string; index?: number }[];
      walletName?: string;
      walletApp?: string;
      /** Refuse if no shared key belongs to `rewardAddress` (the one-account register). */
      mustMatch?: boolean;
    },
  ): Promise<Result<{ wallet: WalletView; listed: (number | null)[]; available: (number | null)[] }>> {
    const ownerId = session.accountId;
    const linked = await this.#linked(ownerId);
    if (!linked.has(input.rewardAddress)) {
      return fail("INVALID_REQUEST", "link this wallet to your profile first (sign a link message with it)", { field: "rewardAddress" });
    }
    const shared = new Map<string, { keyHex: string; index: number | null }>();
    for (const a of input.accounts) {
      const key = parseBip32PublicKey(a.publicKeyHex);
      if (!key.ok) return key;
      const derived = new AccountAddresses(key.value, a.index ?? 0, this.#netId);
      if (!shared.has(derived.rewardAddress)) shared.set(derived.rewardAddress, { keyHex: bip32PublicKeyHex(key.value), index: a.index ?? null });
    }
    if (input.mustMatch && input.accounts.length > 0 && !shared.has(input.rewardAddress)) {
      return fail("INVALID_REQUEST", "that account public key does not belong to this stake address", { field: "accountPublicKeyHex" });
    }
    const now = this.#d.clock.now();
    const app = input.walletApp ?? linked.get(input.rewardAddress) ?? null;
    const walletName = input.walletName ? cleanName(input.walletName) : undefined;
    await this.#sync(ownerId);

    // Which wallet. Accounts are only ever together because one wallet shared
    // them, so: the wallet already holding the signed account, or one already
    // holding an account shared now (the same stake address is certain) — an
    // account known only by its link, alone in a wallet made for it, joins —
    // or else a new wallet.
    const rows = await this.#d.store.accounts(ownerId);
    const aloneByLink = (r: StakeAccountRecord) => r.accountKeyHex === null && rows.filter((x) => x.groupId === r.groupId).length === 1;
    const signedRow = rows.find((r) => r.rewardAddress === input.rewardAddress);
    const sharedRow = rows.find((r) => r.rewardAddress !== input.rewardAddress && shared.has(r.rewardAddress) && !aloneByLink(r));
    let group: WalletGroup | undefined;
    if (signedRow && !aloneByLink(signedRow)) group = await this.#d.store.group(ownerId, signedRow.groupId);
    if (!group && sharedRow) {
      group = await this.#d.store.group(ownerId, sharedRow.groupId);
      if (group && signedRow) await this.#d.store.joinGroup(ownerId, signedRow.rewardAddress, group.id, now);
    }
    if (!group && signedRow) {
      group = await this.#d.store.group(ownerId, signedRow.groupId);
      // A wallet named automatically after the app takes the better name the wallet gave.
      if (group && walletName && group.name === (app ?? "Wallet") && group.name !== walletName) {
        await this.#d.store.renameGroup(ownerId, group.id, walletName);
        group = { ...group, name: walletName };
      }
    }
    group ??= await this.#d.store.createGroup(ownerId, walletName ?? app ?? "Wallet", now, "browser");

    // The signed account: always in.
    const own = shared.get(input.rewardAddress);
    await this.#d.store.upsertAccount({
      rewardAddress: input.rewardAddress,
      groupId: group.id,
      ownerId,
      accountIndex: own?.index ?? null,
      accountKeyHex: own?.keyHex ?? null,
      now,
      status: "active",
      source: own ? "connect" : "link",
      sourceWallet: app,
    });
    const listed: (number | null)[] = [own?.index ?? null];
    const available: (number | null)[] = [];

    // The others, lowest index first: used ones listed, the first unused one available.
    const others = [...shared.entries()].filter(([reward]) => reward !== input.rewardAddress).sort((a, b) => (a[1].index ?? 1e9) - (b[1].index ?? 1e9));
    const used = await Promise.all(others.map(([reward]) => this.#isUsed(reward)));
    let offeredNext = false;
    for (const [k, [reward, a]] of others.entries()) {
      const existing = await this.#d.store.account(ownerId, reward);
      if (existing && existing.groupId !== group.id && aloneByLink(existing)) {
        await this.#d.store.joinGroup(ownerId, reward, group.id, now);
      }
      if (!used[k] && !existing) {
        if (offeredNext) continue;
        offeredNext = true;
      }
      const status: AccountStatus = used[k] || linked.has(reward) || existing?.status === "active" ? "active" : "available";
      await this.#d.store.upsertAccount({
        rewardAddress: reward,
        groupId: group.id,
        ownerId,
        accountIndex: a.index,
        accountKeyHex: a.keyHex,
        now,
        status,
        source: "connect",
        sourceWallet: app,
      });
      (status === "active" ? listed : available).push(a.index);
    }
    await this.#d.store.dropEmptyGroups(ownerId);
    const view = await this.wallet(session, group.id);
    return view.ok ? ok({ wallet: view.value, listed, available }) : view;
  }

  /**
   * A pasted account key. If it belongs to a stake account already on the
   * profile (the same stake address: certain), that account gains its key.
   * Otherwise it is added on its own, watch-only — everything visible,
   * nothing signable, not counted as yours, and it cannot sign in. It is
   * never put with other accounts: nothing says it belongs with them.
   */
  async addKey(
    session: Session,
    input: { key: string; accountIndex?: number; walletName?: string },
  ): Promise<Result<{ wallet: WalletView; rewardAddress: string; watchOnly: boolean; existing: boolean }>> {
    const ownerId = session.accountId;
    const parsed = parseAccountKey(input.key);
    if (!parsed.ok) return parsed;
    const keyHex = bip32PublicKeyHex(parsed.value.key);
    const derived = new AccountAddresses(parsed.value.key, input.accountIndex ?? 0, this.#netId);
    const reward = derived.rewardAddress;
    const { labels } = await this.#sync(ownerId);
    const now = this.#d.clock.now();
    const existing = await this.#d.store.account(ownerId, reward);
    let group = existing ? await this.#d.store.group(ownerId, existing.groupId) : undefined;
    group ??= await this.#d.store.createGroup(ownerId, input.walletName ? cleanName(input.walletName) : `Watched · ${accountKeyFingerprint(parsed.value.key).slice(0, 4)}`, now, "watch");
    await this.#d.store.upsertAccount({
      rewardAddress: reward,
      groupId: group.id,
      ownerId,
      accountIndex: input.accountIndex ?? existing?.accountIndex ?? null,
      accountKeyHex: keyHex,
      now,
      status: "active",
      source: "paste",
      sourceWallet: null,
    });
    const view = await this.wallet(session, group.id);
    return view.ok ? ok({ wallet: view.value, rewardAddress: reward, watchOnly: !labels.has(reward), existing: existing !== undefined }) : view;
  }

  // --- arranging -------------------------------------------------------------------------

  async rename(session: Session, groupId: string, name: string): Promise<Result<true>> {
    const trimmed = name.trim().replace(/\s+/g, " ");
    if (trimmed === "" || trimmed.length > 40) return fail("INVALID_REQUEST", "a wallet name is 1–40 characters", { field: "name" });
    return (await this.#d.store.renameGroup(session.accountId, groupId, trimmed)) ? ok(true) : fail("INVALID_REQUEST", "no such wallet on this profile");
  }

  async setKind(session: Session, groupId: string, kind: string | null, label?: string): Promise<Result<true>> {
    if (kind !== null && !(WALLET_KINDS as readonly string[]).includes(kind)) {
      return fail("INVALID_REQUEST", `kind is one of ${WALLET_KINDS.join(", ")}, or null`, { field: "kind" });
    }
    let clean: string | null = null;
    if (kind === "custom") {
      clean = cleanName(label ?? "", 24);
      if (clean === "") return fail("INVALID_REQUEST", "your own label is 1–24 characters", { field: "label" });
    }
    return (await this.#d.store.setKind(session.accountId, groupId, kind as WalletKind | null, clean)) ? ok(true) : fail("INVALID_REQUEST", "no such wallet on this profile");
  }

  async setAdvanced(session: Session, groupId: string, advanced: boolean): Promise<Result<true>> {
    return (await this.#d.store.setAdvanced(session.accountId, groupId, advanced)) ? ok(true) : fail("INVALID_REQUEST", "no such wallet on this profile");
  }

  async setTrack(session: Session, rewardAddress: string, track: Track): Promise<Result<true>> {
    for (const k of TRACK_CHAINS) {
      const v = track[k];
      if (!Number.isInteger(v) || v < 0 || v > TRACK_MAX) {
        return fail("INVALID_REQUEST", `${k}: track 0 to ${TRACK_MAX} addresses`, { field: k });
      }
    }
    const updated = await this.#d.store.setTrack(session.accountId, rewardAddress, track, this.#d.clock.now());
    return updated ? ok(true) : fail("INVALID_REQUEST", "no such stake account on this profile");
  }

  /** An available account, listed and counted from now on. */
  async activate(session: Session, rewardAddress: string): Promise<Result<true>> {
    return (await this.#d.store.setStatus(session.accountId, rewardAddress, "active", this.#d.clock.now()))
      ? ok(true)
      : fail("INVALID_REQUEST", "no such stake account on this profile");
  }

  /**
   * Forget an account key. A linked account falls back to its stake address
   * alone; a watch-only one is nothing without it, so it goes.
   */
  async forgetKey(session: Session, rewardAddress: string): Promise<Result<{ removed: boolean }>> {
    const ownerId = session.accountId;
    const record = await this.#d.store.account(ownerId, rewardAddress);
    if (!record) return fail("INVALID_REQUEST", "no such stake account on this profile");
    if ((await this.#linked(ownerId)).has(rewardAddress)) {
      await this.#d.store.forgetKey(ownerId, rewardAddress, this.#d.clock.now());
      return ok({ removed: false });
    }
    await this.#d.store.removeAccount(ownerId, rewardAddress);
    return ok({ removed: true });
  }

  /** Take a watch-only or available account off the profile. A linked one is unlinked first (sessions). */
  async remove(session: Session, rewardAddress: string): Promise<Result<true>> {
    const ownerId = session.accountId;
    if ((await this.#linked(ownerId)).has(rewardAddress)) {
      return fail("INVALID_REQUEST", "this stake account signs in to your profile: unlink it first (POST /v1/sessions/unlink)", { reason: "linked" });
    }
    if (!(await this.#d.store.account(ownerId, rewardAddress))) return fail("INVALID_REQUEST", "no such stake account on this profile");
    await this.#d.store.removeAccount(ownerId, rewardAddress);
    return ok(true);
  }

  // --- reading ----------------------------------------------------------------------------

  async #stakeAccountView(record: StakeAccountRecord, linked: boolean, pools: Map<string, StakePool>): Promise<StakeAccountView> {
    const chain = this.#d.chain;
    const [stakeState, onChainBase] = await Promise.all([
      chain.stake.getStakeAccount(record.rewardAddress),
      chain.accounts.getAccountAddresses(record.rewardAddress),
    ]);
    const track = record.track;
    const rows: Record<TrackChain, AddressRow[]> = { external: [], internal: [], enterprise: [], enterpriseInternal: [] };
    const elsewhere: AddressRow[] = [];
    let disc: Record<TrackChain, ChainDiscovery> = { external: NO_LOOK, internal: NO_LOOK, enterprise: NO_LOOK, enterpriseInternal: NO_LOOK };
    let utxos: Map<string, Utxo[]>;
    let info: Map<string, AssetInfo>;
    let key: KeyDetails | null = null;
    let receive: StakeAccountView["receive"] = null;

    if (record.accountKeyHex) {
      const index = record.accountIndex ?? 0;
      const derived = addressesFor(record.accountKeyHex, index, this.#netId);
      const parsed = parseBip32PublicKey(record.accountKeyHex);
      if (parsed.ok) key = keyDetails(parsed.value, index, derived.stakeKeyHash);

      // Where each on-chain base address sits: derive along both chains until all are placed, up to TRACK_MAX.
      const position = new Map<string, DerivedAddress>();
      const unplaced = new Set(onChainBase);
      const reach = Math.max(track.external, track.internal);
      for (let i = 0; i < TRACK_MAX && (unplaced.size > 0 || i < reach); i++) {
        for (const role of ["external", "internal"] as const) {
          if (i >= track[role] && unplaced.size === 0) continue;
          const d = derived.address("base", role, i);
          position.set(d.address, d);
          unplaced.delete(d.address);
        }
      }
      const usedBase = new Set(onChainBase);
      for (const role of ["external", "internal"] as const) {
        const usedIdx = onChainBase.map((a) => position.get(a)).filter((p): p is DerivedAddress => p?.role === role).map((p) => p.index).sort((a, b) => a - b);
        disc[role] = { tracked: track[role], lookedAt: TRACK_MAX, lastUsed: usedIdx.at(-1) ?? null, usedCount: usedIdx.length, stopped: "stake-key" };
      }

      // Enterprise chains: looked at one by one — the tracking number, then the 20-address rule —
      // and always as far as the last inbox address cardafin handed out.
      const enterpriseUsedAt = (role: PaymentRole) => (i: number) => chain.accounts.isUsed(derived.address("enterprise", role, i).address);
      const handedOut = this.#d.payments ? await this.#d.payments.allocated(record.rewardAddress) : [];
      const inboxReach = handedOut.length ? Math.min(TRACK_MAX, Math.max(...handedOut) + 1) : 0;
      const [ent, entInt] = await Promise.all([
        gapScan(enterpriseUsedAt("external"), { min: Math.max(track.enterprise, inboxReach) }),
        gapScan(enterpriseUsedAt("internal"), { min: track.enterpriseInternal }),
      ]);
      disc = { ...disc, enterprise: lookDiscovery(track.enterprise, ent), enterpriseInternal: lookDiscovery(track.enterpriseInternal, entInt) };
      // The next unused receive address, after the last used one — what a wallet would show.
      const next = derived.address("base", "external", (disc.external.lastUsed ?? -1) + 1);
      receive = { address: next.address, index: next.index, path: next.path };

      const shown: Record<TrackChain, DerivedAddress[]> = {
        external: derived.range("base", "external", 0, track.external),
        internal: derived.range("base", "internal", 0, track.internal),
        enterprise: derived.range("enterprise", "external", 0, track.enterprise),
        enterpriseInternal: derived.range("enterprise", "internal", 0, track.enterpriseInternal),
      };
      const enterpriseUsed = { enterprise: new Set(ent.used), enterpriseInternal: new Set(entInt.used) };
      const hiddenBase = onChainBase.filter((a) => {
        const p = position.get(a);
        return !p || p.index >= track[p.role];
      });
      const hiddenEnterprise = [
        ...ent.used.filter((i) => i >= track.enterprise).map((i) => derived.address("enterprise", "external", i)),
        ...entInt.used.filter((i) => i >= track.enterpriseInternal).map((i) => derived.address("enterprise", "internal", i)),
      ];
      const all = TRACK_CHAINS.flatMap((c) => shown[c].map((d) => d.address));
      utxos = await chain.accounts.getUtxosBatch([...new Set([...all, ...hiddenBase, ...hiddenEnterprise.map((d) => d.address)])]);
      info = await chain.assets.describe([...new Set([...utxos.values()].flat().flatMap((u) => Object.keys(nativeAssetsOf(u.assets))))]);

      for (const c of TRACK_CHAINS) {
        const isUsed = (d: DerivedAddress) => (d.kind === "base" ? usedBase.has(d.address) : enterpriseUsed[c as "enterprise" | "enterpriseInternal"].has(d.index));
        rows[c] = shown[c].map((d) => row(d, isUsed(d), utxos.get(d.address) ?? [], info));
      }
      for (const a of hiddenBase) elsewhere.push(row(position.get(a) ?? { kind: "base", address: a }, true, utxos.get(a) ?? [], info));
      for (const d of hiddenEnterprise) elsewhere.push(row(d, true, utxos.get(d.address) ?? [], info));
    } else {
      // No account key: the chain's base addresses for this stake key, paths unknown.
      utxos = await chain.accounts.getUtxosBatch(onChainBase);
      info = await chain.assets.describe([...new Set([...utxos.values()].flat().flatMap((u) => Object.keys(nativeAssetsOf(u.assets))))]);
      for (const a of onChainBase) elsewhere.push(row({ kind: "base", address: a }, true, utxos.get(a) ?? [], info));
    }

    const seen = new Set<string>();
    const allUtxos = [...utxos.values()].flat().filter((u) => {
      const ref = `${u.txHash}#${u.outputIndex}`;
      if (seen.has(ref)) return false;
      seen.add(ref);
      return true;
    });
    const order: TrackChain[] = [...TRACK_CHAINS];
    return {
      rewardAddress: record.rewardAddress,
      accountIndex: record.accountIndex,
      path: record.accountKeyHex ? accountPath(record.accountIndex ?? 0) : null,
      hasAccountKey: record.accountKeyHex !== null,
      linked,
      status: record.status,
      source: record.source,
      sourceWallet: record.sourceWallet,
      keyAddedAt: record.keyAddedAt,
      key,
      receive,
      stake: {
        registered: stakeState.registered,
        pool: stakeState.poolId ? pools.get(stakeState.poolId) ?? null : null,
        rewardsLovelace: stakeState.rewardsLovelace,
        delegatedSinceEpoch: stakeState.delegatedSinceEpoch,
      },
      track,
      inbox: null,
      addresses: rows,
      elsewhere: elsewhere.sort((a, b) => order.indexOf(a.chain ?? "external") - order.indexOf(b.chain ?? "external") || (a.index ?? 1e9) - (b.index ?? 1e9)),
      discovery: { gapLimit: GAP_LIMIT, trackMax: TRACK_MAX, presets: TRACK_PRESETS, ...disc },
      portfolio: portfolioOf(allUtxos, info),
    };
  }

  async #pools(): Promise<Map<string, StakePool>> {
    return new Map((await this.#d.chain.stake.listPools()).map((p) => [p.poolId, p]));
  }

  async #groupView(group: WalletGroup, mine: StakeAccountRecord[], labels: Map<string, string | null>, pools: Map<string, StakePool>): Promise<WalletView> {
    const active = mine.filter((a) => a.status === "active");
    const views = await Promise.all(active.map((a) => this.#stakeAccountView(a, labels.has(a.rewardAddress), pools)));
    views.sort((a, b) => (a.accountIndex ?? 1e9) - (b.accountIndex ?? 1e9));
    if (this.#d.payments) {
      const inbox = (await this.#d.payments.settings(group.ownerId)).inboxRewardAddress;
      for (const v of views) {
        if (v.rewardAddress === inbox) v.inbox = { handedOut: (await this.#d.payments.allocated(inbox)).length, size: INBOX_SIZE };
      }
    }
    const linkedOne = mine.find((a) => labels.has(a.rewardAddress));
    return {
      id: group.id,
      name: group.name,
      kind: group.kind,
      kindLabel: group.kindLabel,
      advanced: group.advanced,
      createdAt: group.createdAt,
      label: linkedOne ? labels.get(linkedOne.rewardAddress) ?? null : null,
      provenance: provenanceOf(mine),
      stakeAccounts: views,
      available: availableOf(mine),
      portfolio: combine(views.map((v) => v.portfolio)),
      proven: combine(views.filter((v) => v.linked).map((v) => v.portfolio)),
      watchingLovelace: views.filter((v) => !v.linked).reduce((n, v) => n + v.portfolio.lovelace, 0n),
    };
  }

  async wallet(session: Session, groupId: string): Promise<Result<WalletView>> {
    const { groups, accounts, labels } = await this.#sync(session.accountId);
    const group = groups.find((g) => g.id === groupId);
    if (!group) return fail("INVALID_REQUEST", "no such wallet on this profile", { field: "id" });
    const mine = await this.#promoteUsed(session.accountId, accounts.filter((a) => a.groupId === group.id));
    return ok(await this.#groupView(group, mine, labels, await this.#pools()));
  }

  /**
   * Every wallet on the profile. `portfolio` is what is proven yours (linked
   * accounts); `watching` is what watch-only accounts hold, kept apart.
   */
  async overview(session: Session): Promise<{ wallets: WalletSummary[]; portfolio: Portfolio; watching: Portfolio; epoch: number; tracking: { accounts: number; watchOnly: number } }> {
    const { groups, accounts, labels } = await this.#sync(session.accountId);
    const pools = await this.#pools();
    const all = await this.#promoteUsed(session.accountId, accounts);
    const wallets: WalletSummary[] = [];
    const proven: Portfolio[] = [];
    const watching: Portfolio[] = [];
    for (const group of groups) {
      const mine = all.filter((a) => a.groupId === group.id);
      if (mine.length === 0) continue;
      const view = await this.#groupView(group, mine, labels, pools);
      wallets.push({
        id: view.id,
        name: view.name,
        kind: view.kind,
        kindLabel: view.kindLabel,
        label: view.label,
        provenance: view.provenance,
        stakeAccounts: view.stakeAccounts.map((v) => ({
          rewardAddress: v.rewardAddress,
          accountIndex: v.accountIndex,
          hasAccountKey: v.hasAccountKey,
          linked: v.linked,
          source: v.source,
          poolTicker: v.stake.pool?.ticker ?? null,
          lovelace: v.portfolio.lovelace,
          rewardsLovelace: v.stake.rewardsLovelace,
          inbox: v.inbox !== null,
        })),
        available: view.available,
        portfolio: view.portfolio,
        watchingLovelace: view.watchingLovelace,
      });
      proven.push(...view.stakeAccounts.filter((v) => v.linked).map((v) => v.portfolio));
      watching.push(...view.stakeAccounts.filter((v) => !v.linked).map((v) => v.portfolio));
    }
    const active = all.filter((a) => a.status === "active");
    return {
      wallets,
      portfolio: combine(proven),
      watching: combine(watching),
      epoch: await this.#d.chain.stake.currentEpoch(),
      tracking: { accounts: active.length, watchOnly: active.filter((a) => !labels.has(a.rewardAddress)).length },
    };
  }

  /** Every address cardafin tracks for this profile, one row each: what the tracked-addresses list and its exports show. */
  async tracked(session: Session): Promise<{ rows: TrackedRow[]; accounts: number; used: number; funded: number }> {
    const { groups, accounts, labels } = await this.#sync(session.accountId);
    const pools = await this.#pools();
    const rows: TrackedRow[] = [];
    const active = accounts.filter((a) => a.status === "active");
    for (const group of groups) {
      const mine = active.filter((a) => a.groupId === group.id);
      const views = await Promise.all(mine.map((a) => this.#stakeAccountView(a, labels.has(a.rewardAddress), pools)));
      views.sort((a, b) => (a.accountIndex ?? 1e9) - (b.accountIndex ?? 1e9));
      for (const v of views) {
        const base = { walletId: group.id, walletName: group.name, accountIndex: v.accountIndex, rewardAddress: v.rewardAddress };
        rows.push({
          ...base,
          kind: "stake",
          path: v.accountIndex !== null && v.hasAccountKey ? keyPath(v.accountIndex, "staking", 0) : null,
          address: v.rewardAddress,
          status: v.stake.registered ? "registered" : "not-registered",
          where: "tracked",
          lovelace: 0n,
          rewardsLovelace: v.stake.rewardsLovelace,
          tokens: 0,
          nfts: 0,
        });
        const add = (r: AddressRow, where: TrackedRow["where"]) =>
          rows.push({
            ...base,
            kind: r.chain === null ? "base" : KIND_NAME[r.chain],
            path: r.path,
            address: r.address,
            status: !r.used ? "unused" : r.lovelace > 0n || r.tokens + r.nfts > 0 ? "used" : "used-empty",
            where,
            lovelace: r.lovelace,
            rewardsLovelace: 0n,
            tokens: r.tokens,
            nfts: r.nfts,
          });
        for (const c of TRACK_CHAINS) for (const r of v.addresses[c]) add(r, "tracked");
        for (const r of v.elsewhere) add(r, "found");
      }
    }
    const addressRows = rows.filter((r) => r.kind !== "stake");
    return {
      rows,
      accounts: active.length,
      used: addressRows.filter((r) => r.status === "used" || r.status === "used-empty").length,
      funded: addressRows.filter((r) => r.lovelace > 0n || r.tokens + r.nfts > 0).length,
    };
  }

  // --- for payments ---------------------------------------------------------------------------

  /** The profile's wallets, as stored. */
  async groupsOf(ownerId: string): Promise<WalletGroup[]> {
    return (await this.#sync(ownerId)).groups;
  }

  /** The profile's stake accounts, as stored. */
  async records(ownerId: string): Promise<StakeAccountRecord[]> {
    return (await this.#sync(ownerId)).accounts;
  }

  async isLinked(ownerId: string, rewardAddress: string): Promise<boolean> {
    return (await this.#linked(ownerId)).has(rewardAddress);
  }

  /** Listed from now on (an available account chosen as the inbox). */
  async markActive(ownerId: string, rewardAddress: string): Promise<void> {
    await this.#d.store.setStatus(ownerId, rewardAddress, "active", this.#d.clock.now());
  }

  /** An account nothing has used: no base address on chain, never registered, no rewards. */
  async isUnused(rewardAddress: string): Promise<boolean> {
    return !(await this.#isUsed(rewardAddress));
  }

  /** Does this payment address carry this stake address's credential (a base address of that account)? */
  belongsTo(rewardAddress: string, address: string): boolean {
    const stake = parseAddress(rewardAddress);
    const a = parseAddress(address);
    return stake.ok && a.ok && a.value.kind === "base" && a.value.networkId === this.#netId && a.value.stakeCredentialHex === stake.value.stakeCredentialHex;
  }

  /**
   * What an account can spend, and where its change goes. With the account
   * key: every coin on every address cardafin knows of it, and its next
   * unused change and receive addresses. Without it: the coins on the base
   * addresses its stake key has on chain; change goes to the address its
   * wallet gave (`changeAddress`, checked to be this account's), or back
   * to one it already uses.
   */
  async spendable(
    ownerId: string,
    rewardAddress: string,
    opts: { changeAddress?: string } = {},
  ): Promise<Result<{ record: StakeAccountRecord; utxos: Utxo[]; changeAddress: string | null; nextReceive: string | null; view?: StakeAccountView }>> {
    const record = await this.#d.store.account(ownerId, rewardAddress);
    if (!record) return fail("INVALID_REQUEST", "that account is not on your profile", { field: "payFrom" });
    const given = opts.changeAddress && this.belongsTo(rewardAddress, opts.changeAddress) ? opts.changeAddress : null;
    if (!record.accountKeyHex) {
      const onChain = await this.#d.chain.accounts.getAccountAddresses(rewardAddress);
      const batch = await this.#d.chain.accounts.getUtxosBatch(onChain);
      return ok({ record, utxos: [...batch.values()].flat(), changeAddress: given ?? onChain[0] ?? null, nextReceive: onChain[0] ?? given ?? null });
    }
    const view = await this.#stakeAccountView(record, (await this.#linked(ownerId)).has(rewardAddress), await this.#pools());
    const addresses = [...TRACK_CHAINS.flatMap((c) => view.addresses[c]), ...view.elsewhere].filter((r) => r.lovelace > 0n || r.tokens + r.nfts > 0).map((r) => r.address);
    const batch = await this.#d.chain.accounts.getUtxosBatch([...new Set(addresses)]);
    const derived = addressesFor(record.accountKeyHex, record.accountIndex ?? 0, this.#netId);
    return ok({
      record,
      view,
      utxos: [...batch.values()].flat(),
      changeAddress: derived.address("base", "internal", (view.discovery.internal.lastUsed ?? -1) + 1).address,
      nextReceive: derived.address("base", "external", (view.discovery.external.lastUsed ?? -1) + 1).address,
    });
  }

  /** The enterprise address at `index` of an account (an inbox slot). */
  inboxAddress(record: StakeAccountRecord, index: number): string {
    if (!record.accountKeyHex) throw new CardafinError("INVALID_REQUEST", "an inbox account needs its key");
    return addressesFor(record.accountKeyHex, record.accountIndex ?? 0, this.#netId).address("enterprise", "external", index).address;
  }

  async pools(): Promise<{ epoch: number; pools: StakePool[] }> {
    return { epoch: await this.#d.chain.stake.currentEpoch(), pools: await this.#d.chain.stake.listPools() };
  }

  // --- delegation -------------------------------------------------------------------------

  /**
   * Choose a stake account's pool. The stake key proves it agrees: a fresh
   * `proof-of-holding` signature from that stake address — so a watch-only
   * account can be moved too, by whoever holds its key. On the test network
   * that is enough and the delegation applies; on a real network it needs a
   * transaction the wallet signs, which is not built yet.
   */
  async delegate(
    session: Session,
    input: { rewardAddress: string; poolId: string | null; proof: { nonce: string; domain: string; signature: DataSignature } },
  ): Promise<Result<StakeAccountView>> {
    const { accounts, labels } = await this.#sync(session.accountId);
    const record = accounts.find((a) => a.rewardAddress === input.rewardAddress);
    if (!record) return fail("INVALID_REQUEST", "that stake account is not on this profile");
    if (!this.#d.chain.delegator) {
      return fail("NOT_IMPLEMENTED", "changing a delegation on this network needs a transaction signed by your wallet, which cardafin cannot build yet");
    }
    if (!this.#d.identity) throw new CardafinError("NOT_CONFIGURED", "delegation needs the signature verifier");
    const verified = await this.#d.identity.verify({
      signature: input.proof.signature,
      expectedDomain: input.proof.domain,
      network: this.#d.network,
      now: this.#d.clock.now(),
    });
    if (!verified.ok) return verified;
    if (verified.value.nonce !== input.proof.nonce) return fail("INVALID_REQUEST", "the nonce sent does not match the challenge that was signed");
    if (verified.value.purpose !== "proof-of-holding" || verified.value.rewardAddress !== input.rewardAddress) {
      return fail("INVALID_SIGNATURE", "changing a pool needs a proof-of-holding signature from that stake address", { reason: "wrong-proof" });
    }
    const done = await this.#d.chain.delegator.delegate(input.rewardAddress, input.poolId);
    if (!done.ok) return done;
    return ok(await this.#stakeAccountView(record, labels.has(record.rewardAddress), await this.#pools()));
  }
}

const KIND_NAME: Record<TrackChain, TrackedRow["kind"]> = {
  external: "receive",
  internal: "change",
  enterprise: "enterprise",
  enterpriseInternal: "enterprise-change",
};

function keyDetails(key: Bip32PublicKey, index: number, stakeKeyHash: string): KeyDetails {
  return {
    bech32: accountKeyBech32(key),
    hex: bip32PublicKeyHex(key),
    fingerprint: accountKeyFingerprint(key),
    path: accountPath(index),
    stakeKeyPath: keyPath(index, "staking", 0),
    stakeKeyHash,
  };
}

function provenanceOf(accounts: readonly StakeAccountRecord[]): Provenance {
  return {
    sourceWallets: [...new Set(accounts.map((a) => a.sourceWallet).filter((w): w is string => w !== null))],
    sources: [...new Set(accounts.map((a) => a.source))],
  };
}

function availableOf(accounts: readonly StakeAccountRecord[]): AvailableAccount[] {
  return accounts
    .filter((a) => a.status === "available")
    .map((a) => ({ rewardAddress: a.rewardAddress, accountIndex: a.accountIndex, sourceWallet: a.sourceWallet }))
    .sort((a, b) => (a.accountIndex ?? 1e9) - (b.accountIndex ?? 1e9));
}

/** Several portfolios as one. */
export function combine(portfolios: readonly Portfolio[]): Portfolio {
  const byUnit = new Map<string, Portfolio["tokens"][number]>();
  for (const p of portfolios) {
    for (const h of [...p.tokens, ...p.nfts]) {
      const prev = byUnit.get(h.unit);
      byUnit.set(h.unit, prev ? { ...prev, quantity: prev.quantity + h.quantity } : { ...h });
    }
  }
  const holdings = [...byUnit.values()].sort((a, b) => a.name.localeCompare(b.name));
  const policies = new Map<string, number>();
  for (const h of holdings) policies.set(h.policyId, (policies.get(h.policyId) ?? 0) + 1);
  return {
    lovelace: portfolios.reduce((n, p) => n + p.lovelace, 0n),
    lockedLovelace: portfolios.reduce((n, p) => n + p.lockedLovelace, 0n),
    utxoCount: portfolios.reduce((n, p) => n + p.utxoCount, 0),
    tokens: holdings.filter((h) => h.kind === "token"),
    nfts: holdings.filter((h) => h.kind === "nft"),
    policies: [...policies].map(([policyId, units]) => ({ policyId, units })),
  };
}
