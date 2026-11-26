// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The test network: a Cardano stand-in that lives in memory, for the dev
// console, the e2e tests and the harness page. It implements the same read
// ports a real network adapter does — accounts, staking, asset info, the
// explorer — so the modules above it cannot tell the difference. What it
// adds are the controls a harness needs: fund or empty an address, mint,
// delegate, move to the next epoch, and save and restore the whole chain.
//
// What it models, and what it does not:
//   * UTxOs, and every address that has ever held one (so "used, now empty"
//     is real, as the gap-limit scan needs);
//   * every transaction, with its inputs resolved and what spent each
//     output later — what a block explorer shows;
//   * time as Preview has it: one-day epochs, a slot a second, a block
//     about every 20 slots. Epochs follow the clock (and the harness can
//     jump ahead); each epoch that passes pays rewards;
//   * stake keys: registered or not, delegated to which pool, rewards;
//   * pools with margin, cost, pledge, stake and saturation;
//   * asset metadata (name, ticker, decimals, NFT image), minting and supply;
//   * payments: a signed transaction is checked as the ledger would — its
//     coins exist, every key that must sign did, value is conserved, the
//     fee and each output's min-ada are enough — and applied;
//   * stake transactions, signed: registration (with its deposit),
//     delegation, vote delegation, deregistration (with its refund) and
//     reward withdrawals, checked as the ledger checks them;
//   * NOT scripts or validity intervals. Funds from nowhere come from the
//     "faucet" (a harness command, marked as such on every record), and a
//     delegation made through the harness or the app is applied without
//     a fee.

import { encodeEnterpriseAddress, encodeRewardAddress, parseAddress } from "../../core/address.ts";
import type { Assets } from "../../core/assets.ts";
import { addAssets, bytesToHex, hexToAssetName, hexToBytes, isEmptyAssets, nativeAssetsOf, utf8Bytes } from "../../core/assets.ts";
import { blake2b, blake2b224 } from "../../core/blake2b.ts";
import { verifyEd25519 } from "../../core/ed25519.ts";
import { fail } from "../../core/errors.ts";
import { CONWAY_DEFAULT_PARAMS } from "../../core/fees.ts";
import { unitFingerprint } from "../../core/fingerprint.ts";
import type { Network } from "../../core/network.ts";
import { networkId } from "../../core/network.ts";
import type { Result } from "../../core/result.ts";
import { ok } from "../../core/result.ts";
import type { Certificate, Drep, TxOutput, Withdrawal } from "../../core/tx.ts";
import { auxiliaryDataHash, decodeAuxiliaryData, decodeTx, encodeOutput, keyHashOf, paymentKeyHashOf, poolIdOf, policyIdOf, scriptAllows, stakeCredentialOf, stakeSignersOf } from "../../core/tx.ts";
import type { BuiltTx } from "../../core/tx-build.ts";
import { minAdaFor } from "../../core/tx-build.ts";
import type { Utxo } from "../../core/types.ts";
import { utxoRef } from "../../core/types.ts";
import type { AccountReader } from "../../ports/accounts.ts";
import type { AssetInfo, AssetInfoReader } from "../../ports/asset-info.ts";
import type {
  ChainExplorer,
  ExplorerAddress,
  ExplorerAsset,
  ExplorerAssetInfo,
  ExplorerCertificate,
  ExplorerHit,
  ExplorerMovement,
  ExplorerPool,
  ExplorerStake,
  ExplorerSummary,
  ExplorerTx,
  ExplorerTxKind,
  ExplorerTxRef,
  ExplorerTxSummary,
} from "../../ports/explorer.ts";
import type { StakeAccountState, StakeDelegator, StakePool, StakeReader } from "../../ports/stake.ts";
import type { TxSubmitter } from "../../ports/submit.ts";

/** Lovelace a stake key registration locks up, as on mainnet. */
export const STAKE_KEY_DEPOSIT = 2_000_000n;
/** Lovelace a pool registration locks up, as on mainnet (the test network registers no pools by transaction). */
export const POOL_DEPOSIT = 500_000_000n;

/** Preview's epochs are one day long. */
export const EPOCH_SECONDS = 86_400;
const DAY_MS = EPOCH_SECONDS * 1000;
/** A block about every 20 slots, as on every Cardano network. */
const SLOTS_PER_BLOCK = 20;
/** The epoch a fresh test network starts in. */
export const GENESIS_EPOCH = 500;
/** Epochs caught up at most in one go (a network restored after a long pause). */
const MAX_CATCH_UP = 60;

type StakeRecord = { registered: boolean; poolId: string | null; rewards: bigint; since: number | null; drep?: string | null };

/** A DRep as text: "abstain", "no-confidence", or "key:<hash>" / "script:<hash>". */
const drepText = (d: Drep): string => (d.kind === "abstain" ? "abstain" : d.kind === "noConfidence" ? "no-confidence" : `${d.kind}:${d.hash}`);

export type TestnetSummary = {
  network: Network;
  epoch: number;
  utxos: number;
  addressesUsed: number;
  totalLovelace: bigint;
  pools: number;
  delegations: number;
  assets: number;
  transactions: number;
};

export type ChainCertificate = { type: ExplorerCertificate["type"]; rewardAddress: string; poolId: string | null };

/** One transaction as the test network keeps it. */
export type ChainTx = {
  hash: string;
  at: number;
  epoch: number;
  slot: number;
  block: number;
  kind: ExplorerTxKind;
  inputs: Utxo[];
  outputs: TxOutput[];
  fee: bigint;
  mint: Assets;
  certificates: ChainCertificate[];
  deposit: bigint;
  /** Rewards withdrawn by a signed transaction. */
  withdrawals?: { rewardAddress: string; amount: bigint }[];
  size: number;
  note: string | null;
};

/** What a stake account looks like to a wallet. */
export type StakeAccountView = {
  rewardAddress: string;
  registered: boolean;
  poolId: string | null;
  rewards: bigint;
  /** "abstain", "no-confidence", "key:<hash>", "script:<hash>", or null (no vote delegation). */
  drep: string | null;
  /** Lovelace in coins at addresses with this stake part, plus the rewards. */
  controlled: bigint;
  addresses: string[];
};

/** One transaction as a wallet's history shows it. */
export type TxHistoryItem = {
  hash: string;
  at: number;
  block: number;
  inputs: { address: string; assets: Assets }[];
  outputs: { address: string; assets: Assets }[];
  fee: bigint;
  certs: ChainCertificate[];
  withdrawals: { rewardAddress: string; amount: bigint }[];
  mint: Assets;
};

/** What `applyTx` takes: a transaction body in plain terms, with no signatures to check. */
export type PlainTx = {
  inputs: readonly { txHash: string; outputIndex: number }[];
  outputs: readonly TxOutput[];
  fee: bigint;
  mint?: Assets;
  certificates?: readonly ChainCertificate[];
  deposit?: bigint;
  hash?: string;
  size?: number;
};

export type TxOptions = { at?: number; note?: string };

export type TestnetOptions = {
  /** The clock. Default: Date.now. */
  now?: () => number;
};

/** The harness's old shape for a transaction, newest first. */
export type TestnetTx = { txHash: string; at: number; kind: ExplorerTxKind; inputs: number; outputs: { address: string; assets: Assets }[]; fee: bigint };

const SNAPSHOT_VERSION = 1;

const FAUCET_NOTE = "From the test network's faucet: a harness command. A real network has no faucet.";
const RETURN_NOTE = "Handed back to the test network's faucet: a harness command. Its tokens are burned.";
const HARNESS_DELEGATION_NOTE = "Applied by the test network directly (the harness, or the app's test-network shortcut): no fee or deposit was taken.";

const neg = (assets: Assets): Assets => Object.fromEntries(Object.entries(assets).map(([k, v]) => [k, -v]));
const cleaned = (assets: Assets): Assets => Object.fromEntries(Object.entries(assets).filter(([, v]) => v !== 0n));
const copyUtxo = (u: Utxo): Utxo => ({ ...u, assets: { ...u.assets } });

export class Testnet implements AccountReader, StakeReader, StakeDelegator, AssetInfoReader, TxSubmitter, ChainExplorer {
  readonly network: Network;
  readonly faucetAddress: string;
  readonly #now: () => number;
  readonly #utxos = new Map<string, Utxo>();
  readonly #used = new Set<string>();
  readonly #stake = new Map<string, StakeRecord>();
  readonly #pools = new Map<string, StakePool>();
  readonly #assets = new Map<string, AssetInfo>();
  /** Oldest first. */
  readonly #txs: ChainTx[] = [];
  readonly #txByHash = new Map<string, ChainTx>();
  readonly #spentBy = new Map<string, string>();
  readonly #labels = new Map<string, string>();
  #labeler: ((key: string) => string | null) | undefined;
  /** The moment slot 0 began. The harness's "next epoch" moves it a day back. */
  #genesis: number;
  /** The last epoch rewards were paid for. */
  #rewardedEpoch: number;
  #counter = 0;
  #changed = 0;

  constructor(network: Network = "Preview", opts: TestnetOptions = {}) {
    this.network = network;
    this.#now = opts.now ?? Date.now;
    const now = this.#now();
    this.#genesis = now - (now % DAY_MS) - GENESIS_EPOCH * DAY_MS;
    this.#rewardedEpoch = GENESIS_EPOCH;
    const faucet = encodeEnterpriseAddress(networkId(network), bytesToHex(blake2b224(utf8Bytes("cardafin-testnet-faucet"))));
    if (!faucet.ok) throw faucet.error;
    this.faucetAddress = faucet.value;
    this.#labels.set(this.faucetAddress, "Test network faucet");
  }

  /** Bumped by every change: the dev server saves the chain when it moves. */
  get changes(): number {
    return this.#changed;
  }

  // --- time -------------------------------------------------------------------------

  #slotAt(at: number): number {
    return Math.max(0, Math.floor((at - this.#genesis) / 1000));
  }

  #epochNow(): number {
    return Math.floor(this.#slotAt(this.#now()) / EPOCH_SECONDS);
  }

  /** Pay rewards for every epoch that has ended since they were last paid. */
  #sync(): void {
    const epoch = this.#epochNow();
    if (epoch <= this.#rewardedEpoch) return;
    const behind = Math.min(epoch - this.#rewardedEpoch, MAX_CATCH_UP);
    for (let i = 0; i < behind; i++) this.#payRewards(this.#rewardedEpoch + i + 1);
    this.#rewardedEpoch = epoch;
    this.#changed += 1;
  }

  /**
   * 0.0137% of each delegated account's stake per epoch (≈5% a year), less
   * in an oversaturated pool — a harness, not an economics model.
   */
  #payRewards(epoch: number): void {
    for (const [credential, record] of this.#stake) {
      if (!record.registered || !record.poolId) continue;
      if (record.since !== null && record.since > epoch) continue;
      const pool = this.#pools.get(record.poolId);
      if (!pool || (pool.retiringEpoch !== null && pool.retiringEpoch <= epoch)) continue;
      const stake = this.#stakeOf(credential);
      const saturationPenalty = pool.saturationPercent > 100 ? 100 / pool.saturationPercent : 1;
      record.rewards += (stake * 137n * BigInt(Math.round(saturationPenalty * 1000))) / 1_000_000_000n;
    }
  }

  // --- harness controls -------------------------------------------------------------

  /** A new UTxO at `address`, from the faucet. Deterministic tx hashes: the same commands, the same chain. */
  fund(address: string, assets: Assets, opts: TxOptions = {}): Utxo {
    return this.fundMany([{ address, assets }], opts)[0]!;
  }

  /**
   * One faucet transaction paying several outputs. Tokens in it are minted
   * by it (the faucet's tokens come from nowhere, so the record says so).
   */
  fundMany(outputs: readonly TxOutput[], opts: TxOptions = {}): Utxo[] {
    const checked = outputs.map((o) => ({ address: this.#payable(o.address), assets: { ...o.assets } }));
    if (checked.length === 0) throw new Error("nothing to fund");
    this.#counter += 1;
    const hash = bytesToHex(blake2b(utf8Bytes(`cardafin-testnet-tx-${this.#counter}`), 32));
    const tokens = nativeAssetsOf(checked.reduce<Assets>((sum, o) => addAssets(sum, o.assets), {}));
    const kind: ExplorerTxKind = Object.keys(tokens).length > 0 ? "mint" : "faucet";
    this.#record({ hash, inputs: [], outputs: checked, fee: 0n, mint: tokens, kind, note: opts.note ?? FAUCET_NOTE, at: opts.at, size: this.#estimateSize(checked) });
    return checked.map((o, i) => copyUtxo(this.#utxos.get(`${hash}#${i}`)!));
  }

  /** Spend everything at `address` back to the faucet. It stays "used". Returns what was there. */
  empty(address: string, opts: TxOptions = {}): Assets {
    const inputs = [...this.#utxos.values()].filter((u) => u.address === address);
    if (inputs.length === 0) return {};
    const taken = inputs.reduce<Assets>((sum, u) => addAssets(sum, u.assets), {});
    this.#counter += 1;
    const hash = bytesToHex(blake2b(utf8Bytes(`cardafin-testnet-return-${this.#counter}`), 32));
    this.#record({ hash, inputs, outputs: [], fee: 0n, mint: neg(nativeAssetsOf(taken)), kind: "return", note: opts.note ?? RETURN_NOTE, at: opts.at, size: 60 + inputs.length * 40 });
    return taken;
  }

  /**
   * Apply a transaction without checking signatures — for building the
   * seeded history, where the test network plays every wallet. Coins must
   * exist and value must balance: inputs + minted = outputs + fee + deposit.
   */
  applyTx(tx: PlainTx, opts: TxOptions = {}): ChainTx {
    const inputs: Utxo[] = [];
    for (const input of tx.inputs) {
      const ref = `${input.txHash}#${input.outputIndex}`;
      const utxo = this.#utxos.get(ref);
      if (!utxo || inputs.some((u) => utxoRef(u) === ref)) throw new Error(`applyTx: ${ref} does not exist, or was already spent`);
      inputs.push(utxo);
    }
    const mint = tx.mint ?? {};
    const deposit = tx.deposit ?? 0n;
    const have = addAssets(inputs.reduce<Assets>((s, u) => addAssets(s, u.assets), {}), mint);
    const spend = addAssets(tx.outputs.reduce<Assets>((s, o) => addAssets(s, o.assets), {}), { lovelace: tx.fee + deposit });
    for (const unit of new Set([...Object.keys(have), ...Object.keys(spend)])) {
      if ((have[unit] ?? 0n) !== (spend[unit] ?? 0n)) throw new Error(`applyTx: value is not conserved (${unit})`);
    }
    const outputs = tx.outputs.map((o) => ({ address: this.#payable(o.address), assets: cleaned(o.assets) }));
    this.#counter += 1;
    const hash = tx.hash ?? bytesToHex(blake2b(utf8Bytes(`cardafin-testnet-applied-${this.#counter}`), 32));
    const certificates = [...(tx.certificates ?? [])];
    const kind: ExplorerTxKind = certificates.length > 0 ? "delegation" : Object.keys(mint).length > 0 ? "mint" : "payment";
    return this.#record({ hash, inputs, outputs, fee: tx.fee, mint, kind, certificates, deposit, note: opts.note ?? null, at: opts.at, size: tx.size ?? this.#estimateSize(outputs) + inputs.length * 40 + 100 });
  }

  /** A transaction `buildTx` made, applied as if signed. */
  applyBuilt(built: BuiltTx, opts: TxOptions = {}): ChainTx {
    return this.applyTx({ inputs: built.body.inputs, outputs: built.body.outputs, fee: built.body.fee, hash: built.hash, size: built.size }, opts);
  }

  addPool(pool: StakePool): void {
    this.#pools.set(pool.poolId, { ...pool });
    this.#changed += 1;
  }

  registerAsset(info: AssetInfo): void {
    this.#assets.set(info.unit, { ...info });
    this.#changed += 1;
  }

  /** Every asset the network has metadata for. */
  registeredAssets(): AssetInfo[] {
    return [...this.#assets.values()].map((a) => ({ ...a }));
  }

  setRewards(rewardAddress: string, lovelace: bigint): void {
    const record = this.#stakeRecord(rewardAddress);
    record.rewards = lovelace;
    this.#changed += 1;
  }

  /** A name for an address, stake address or pool, shown by the explorer when labels are on. */
  setLabel(key: string, label: string): void {
    this.#labels.set(key, label);
  }

  /** Names for things not labelled one by one (a test wallet's base addresses, say). */
  setLabeler(labeler: (key: string) => string | null): void {
    this.#labeler = labeler;
  }

  labelOf(key: string): string | null {
    return this.#labels.get(key) ?? this.#labeler?.(key) ?? null;
  }

  /** The epoch a moment falls in. */
  epochAt(at: number): number {
    return Math.floor(this.#slotAt(at) / EPOCH_SECONDS);
  }

  /** Move to the next epoch now, and pay its rewards. */
  nextEpoch(): number {
    this.#sync();
    this.#genesis -= DAY_MS;
    this.#sync();
    return this.#epochNow();
  }

  /** Jump to an epoch (tests). Rewards are not paid for the epochs jumped over. */
  setEpoch(epoch: number): void {
    const current = this.#epochNow();
    this.#genesis -= (epoch - current) * DAY_MS;
    this.#rewardedEpoch = epoch;
    this.#changed += 1;
  }

  summary(): TestnetSummary {
    this.#sync();
    let totalLovelace = 0n;
    for (const utxo of this.#utxos.values()) totalLovelace += utxo.assets["lovelace"] ?? 0n;
    return {
      network: this.network,
      epoch: this.#epochNow(),
      utxos: this.#utxos.size,
      addressesUsed: this.#used.size,
      totalLovelace,
      pools: this.#pools.size,
      delegations: [...this.#stake.values()].filter((s) => s.poolId).length,
      assets: this.#assets.size,
      transactions: this.#txs.length,
    };
  }

  allUtxos(): Utxo[] {
    return [...this.#utxos.values()].map(copyUtxo);
  }

  /** The UTxOs at these addresses, for the scenario's coin picking. */
  utxosAt(addresses: Iterable<string>): Utxo[] {
    const want = new Set(addresses);
    return [...this.#utxos.values()].filter((u) => want.has(u.address)).map(copyUtxo);
  }

  // --- helpers ----------------------------------------------------------------------

  #payable(address: string): string {
    const parsed = parseAddress(address);
    if (!parsed.ok || parsed.value.kind === "reward") {
      throw new Error(`cannot fund ${address}: not a payment address`);
    }
    if (parsed.value.networkId !== networkId(this.network)) {
      throw new Error(`cannot fund ${address}: it is for another network`);
    }
    return parsed.value.bech32;
  }

  #estimateSize(outputs: readonly TxOutput[]): number {
    return 60 + outputs.reduce((n, o) => n + encodeOutput(o).length, 0);
  }

  #record(t: {
    hash: string;
    inputs: Utxo[];
    outputs: TxOutput[];
    fee: bigint;
    mint: Assets;
    kind: ExplorerTxKind;
    note: string | null;
    at: number | undefined;
    size: number;
    certificates?: ChainCertificate[];
    deposit?: bigint;
    withdrawals?: { rewardAddress: string; amount: bigint }[];
  }): ChainTx {
    if (this.#txByHash.has(t.hash)) throw new Error(`transaction ${t.hash} is already on chain`);
    const at = t.at ?? this.#now();
    if (t.at === undefined) this.#sync();
    const slot = this.#slotAt(at);
    const tx: ChainTx = {
      hash: t.hash,
      at,
      epoch: Math.floor(slot / EPOCH_SECONDS),
      slot,
      block: Math.floor(slot / SLOTS_PER_BLOCK),
      kind: t.kind,
      inputs: t.inputs.map(copyUtxo),
      outputs: t.outputs.map((o) => ({ address: o.address, assets: { ...o.assets } })),
      fee: t.fee,
      mint: cleaned(t.mint),
      certificates: t.certificates ?? [],
      deposit: t.deposit ?? 0n,
      ...(t.withdrawals && t.withdrawals.length ? { withdrawals: t.withdrawals.map((w) => ({ ...w })) } : {}),
      size: t.size,
      note: t.note,
    };
    for (const input of tx.inputs) {
      const ref = utxoRef(input);
      this.#utxos.delete(ref);
      this.#spentBy.set(ref, tx.hash);
    }
    tx.outputs.forEach((o, i) => {
      const utxo: Utxo = { txHash: tx.hash, outputIndex: i, address: o.address, assets: { ...o.assets } };
      this.#utxos.set(utxoRef(utxo), utxo);
      this.#used.add(o.address);
    });
    // Kept in time order: the seeded history is applied oldest first, live ones arrive now.
    let i = this.#txs.length;
    while (i > 0 && this.#txs[i - 1]!.at > tx.at) i--;
    this.#txs.splice(i, 0, tx);
    this.#txByHash.set(tx.hash, tx);
    this.#changed += 1;
    return tx;
  }

  #credential(rewardAddress: string): string {
    const parsed = parseAddress(rewardAddress);
    if (!parsed.ok || parsed.value.kind !== "reward" || !parsed.value.stakeCredentialHex) {
      throw new Error(`${rewardAddress} is not a stake address`);
    }
    return parsed.value.stakeCredentialHex;
  }

  #stakeRecord(rewardAddress: string): StakeRecord {
    const credential = this.#credential(rewardAddress);
    let record = this.#stake.get(credential);
    if (!record) {
      record = { registered: false, poolId: null, rewards: 0n, since: null };
      this.#stake.set(credential, record);
    }
    return record;
  }

  #stakeOf(credential: string): bigint {
    let total = 0n;
    for (const utxo of this.#utxos.values()) {
      const parsed = parseAddress(utxo.address);
      if (parsed.ok && parsed.value.stakeCredentialHex === credential) total += utxo.assets["lovelace"] ?? 0n;
    }
    return total;
  }

  #rewardAddressOf(credential: string): string {
    const r = encodeRewardAddress(networkId(this.network), credential);
    if (!r.ok) throw r.error;
    return r.value;
  }

  // --- AccountReader -------------------------------------------------------------------

  async getAccountAddresses(rewardAddress: string): Promise<string[]> {
    const credential = this.#credential(rewardAddress);
    return [...this.#used].filter((address) => {
      const parsed = parseAddress(address);
      return parsed.ok && parsed.value.kind !== "reward" && parsed.value.stakeCredentialHex === credential;
    });
  }

  async getUtxosBatch(addresses: readonly string[]): Promise<Map<string, Utxo[]>> {
    const out = new Map<string, Utxo[]>(addresses.map((a) => [a, []]));
    for (const utxo of this.#utxos.values()) {
      out.get(utxo.address)?.push(copyUtxo(utxo));
    }
    return out;
  }

  async isUsed(address: string): Promise<boolean> {
    return this.#used.has(address);
  }

  // --- StakeReader / StakeDelegator ------------------------------------------------------

  async getStakeAccount(rewardAddress: string): Promise<StakeAccountState> {
    this.#sync();
    const record = this.#stake.get(this.#credential(rewardAddress));
    return {
      rewardAddress,
      registered: record?.registered ?? false,
      poolId: record?.registered ? record.poolId : null,
      rewardsLovelace: record?.rewards ?? 0n,
      delegatedSinceEpoch: record?.registered && record.poolId ? record.since : null,
    };
  }

  async listPools(): Promise<StakePool[]> {
    return [...this.#pools.values()].map((p) => ({ ...p }));
  }

  async currentEpoch(): Promise<number> {
    this.#sync();
    return this.#epochNow();
  }

  async delegate(rewardAddress: string, poolId: string | null): Promise<Result<StakeAccountState>> {
    const applied = this.applyDelegation(rewardAddress, poolId);
    return applied.ok ? ok(await this.getStakeAccount(rewardAddress)) : applied;
  }

  /**
   * The delegation itself, synchronously, recorded as a certificate
   * transaction. A change takes effect two epochs on, as on mainnet, unless
   * `sinceEpoch` says when it did (for seeding).
   */
  applyDelegation(rewardAddress: string, poolId: string | null, sinceEpoch?: number, opts: TxOptions & { paidBy?: Utxo } = {}): Result<true> {
    let record: StakeRecord;
    try {
      record = this.#stakeRecord(rewardAddress);
    } catch (e) {
      return fail("INVALID_ADDRESS", (e as Error).message);
    }
    const epoch = this.#epochNow();
    const certificates: ChainCertificate[] = [];
    if (poolId === null) {
      if (record.registered) certificates.push({ type: "deregistration", rewardAddress, poolId: null });
      const refund = record.registered;
      record.registered = false;
      record.poolId = null;
      record.since = null;
      if (refund) this.#certTx(certificates, -STAKE_KEY_DEPOSIT, opts);
      this.#changed += 1;
      return ok(true);
    }
    const pool = this.#pools.get(poolId);
    if (!pool) return fail("INVALID_REQUEST", "no such pool on the test network", { poolId });
    if (pool.retiringEpoch !== null && pool.retiringEpoch <= epoch) {
      return fail("INVALID_REQUEST", `${pool.ticker} has retired`, { poolId });
    }
    const registering = !record.registered;
    if (registering) certificates.push({ type: "registration", rewardAddress, poolId: null });
    record.registered = true;
    if (record.poolId !== poolId) {
      certificates.push({ type: "delegation", rewardAddress, poolId });
      record.poolId = poolId;
      record.since = sinceEpoch ?? epoch + 2;
    }
    if (certificates.length > 0) this.#certTx(certificates, registering ? STAKE_KEY_DEPOSIT : 0n, opts);
    this.#changed += 1;
    return ok(true);
  }

  /** A certificate transaction: paid for by a coin when one is given (the seeded history), else by no one (the harness). */
  #certTx(certificates: ChainCertificate[], deposit: bigint, opts: TxOptions & { paidBy?: Utxo }): void {
    const payer = opts.paidBy;
    if (payer && this.#utxos.has(utxoRef(payer))) {
      const fee = 172_000n + 4_400n * BigInt(certificates.length) * 10n;
      const change = (payer.assets["lovelace"] ?? 0n) - fee - deposit;
      if (change >= minAdaFor({ address: payer.address, assets: payer.assets })) {
        this.applyTx({ inputs: [payer], outputs: [{ address: payer.address, assets: { ...payer.assets, lovelace: change } }], fee, certificates, deposit, size: 280 + certificates.length * 40 }, opts.at !== undefined ? { at: opts.at } : {});
        return;
      }
    }
    this.#counter += 1;
    const hash = bytesToHex(blake2b(utf8Bytes(`cardafin-testnet-cert-${this.#counter}`), 32));
    this.#record({ hash, inputs: [], outputs: [], fee: 0n, mint: {}, kind: "delegation", certificates, note: opts.note ?? HARNESS_DELEGATION_NOTE, at: opts.at, size: 120 });
  }

  // --- TxSubmitter ------------------------------------------------------------------------

  /** The current slot: a slot a second, since this network's genesis. */
  async currentSlot(): Promise<number> {
    return this.#slotAt(this.#now());
  }

  /**
   * Check a signed transaction as the ledger would, then apply it: a payment,
   * or a mint or burn under native-script policies, with its metadata.
   */
  async submitTx(bytes: Uint8Array): Promise<Result<{ txHash: string }>> {
    const decoded = decodeTx(bytes);
    if (!decoded.ok) return decoded;
    const { body, hash, witnesses, nativeScripts, auxData } = decoded.value;
    const refuse = (message: string, details?: Record<string, unknown>) => fail("INVALID_REQUEST", `the test network refused the transaction: ${message}`, details);
    if (body.inputs.length === 0) return refuse("it spends nothing");
    const bodyHash = hexToBytes(hash);
    const signed = new Set<string>();
    for (const w of witnesses) {
      if (!verifyEd25519(hexToBytes(w.vkey), bodyHash, hexToBytes(w.signature))) return refuse("a signature does not verify");
      signed.add(keyHashOf(w.vkey));
    }
    if (body.ttl !== undefined && this.#slotAt(this.#now()) >= body.ttl) return refuse("its time limit has passed", { ttl: body.ttl });
    if (body.auxDataHash !== undefined || auxData !== null) {
      if (!auxData || body.auxDataHash !== auxiliaryDataHash(auxData)) return refuse("its metadata does not match the hash in its body");
    }
    let inSum: Assets = {};
    const inputs: Utxo[] = [];
    for (const input of body.inputs) {
      const ref = `${input.txHash}#${input.outputIndex}`;
      const utxo = this.#utxos.get(ref);
      if (!utxo || inputs.some((u) => utxoRef(u) === ref)) return refuse("a coin it spends does not exist, or was already spent", { input: ref });
      inputs.push(utxo);
      const keyHash = paymentKeyHashOf(utxo.address);
      if (!keyHash || !signed.has(keyHash)) return refuse("a coin it spends was not signed for by its key", { input: ref, address: utxo.address });
      inSum = addAssets(inSum, utxo.assets);
    }
    for (const k of body.requiredSigners) if (!signed.has(k)) return refuse("a key it names as a signer did not sign");
    const stake = this.#checkStake(body.certificates ?? [], body.withdrawals ?? [], signed);
    if (!stake.ok) return refuse(stake.error.message, stake.error.details as Record<string, unknown> | undefined);
    const mint = body.mint ?? {};
    for (const policy of new Set(Object.keys(mint).map((u) => u.slice(0, 56)))) {
      const script = nativeScripts.find((sc) => policyIdOf(sc) === policy);
      if (!script) return refuse("it mints under a policy whose script it does not carry", { policy });
      if (!scriptAllows(script, signed, body.ttl)) return refuse("the policy does not allow it: its key did not sign, or its time lock has passed", { policy });
    }
    let outSum: Assets = { lovelace: body.fee };
    for (const o of body.outputs) {
      const parsed = parseAddress(o.address);
      if (!parsed.ok || parsed.value.networkId !== networkId(this.network)) return refuse("an output is for another network", { address: o.address });
      if ((o.assets["lovelace"] ?? 0n) < minAdaFor(o)) return refuse("an output carries less than its min-ada", { address: o.address });
      outSum = addAssets(outSum, o.assets);
    }
    const { deposit, refund, withdrawn } = stake.value;
    outSum = addAssets(outSum, { lovelace: deposit });
    const have = addAssets(addAssets(inSum, mint), { lovelace: refund + withdrawn });
    const units = new Set([...Object.keys(have), ...Object.keys(outSum)]);
    for (const unit of units) {
      if ((have[unit] ?? 0n) !== (outSum[unit] ?? 0n)) return refuse("value is not conserved", { unit });
    }
    const minFee = BigInt(CONWAY_DEFAULT_PARAMS.minFeeA) * BigInt(bytes.length) + BigInt(CONWAY_DEFAULT_PARAMS.minFeeB);
    if (body.fee < minFee) return refuse("the fee is too low", { fee: String(body.fee), minFee: String(minFee) });
    if (this.#txByHash.has(hash)) return refuse("it is already on chain");
    const minting = Object.keys(mint).length > 0;
    const applied = stake.value.apply();
    this.#record({
      hash,
      inputs,
      outputs: body.outputs,
      fee: body.fee,
      mint,
      kind: applied.length > 0 ? "delegation" : minting ? "mint" : "payment",
      certificates: applied,
      deposit: deposit - refund,
      withdrawals: (body.withdrawals ?? []).map((w) => ({ rewardAddress: this.#rewardAddressOf(stakeCredentialOf(w.rewardAddress).hash), amount: w.amount })),
      note: null,
      at: undefined,
      size: bytes.length,
    });
    if (minting && auxData) this.#learnCip25(auxData, mint);
    return ok({ txHash: hash });
  }

  /**
   * Stake certificates and withdrawals, checked as the ledger checks them —
   * withdrawals first, then each certificate in order against the state the
   * ones before it left — without changing anything until `apply` is called.
   */
  #checkStake(certs: readonly Certificate[], withdrawals: readonly Withdrawal[], signed: ReadonlySet<string>): Result<{ deposit: bigint; refund: bigint; withdrawn: bigint; apply: () => ChainCertificate[] }> {
    const no = (message: string, details?: Record<string, unknown>) => fail("INVALID_REQUEST", message, details);
    const working = new Map<string, StakeRecord>();
    const recordOf = (credential: string): StakeRecord => {
      let r = working.get(credential);
      if (!r) {
        const saved = this.#stake.get(credential);
        r = saved ? { ...saved } : { registered: false, poolId: null, rewards: 0n, since: null };
        working.set(credential, r);
      }
      return r;
    };
    if (certs.length > 0 || withdrawals.length > 0) this.#sync();
    let withdrawn = 0n;
    for (const w of withdrawals) {
      let cred;
      try {
        cred = stakeCredentialOf(w.rewardAddress);
      } catch {
        return no("a withdrawal is not from a stake address");
      }
      if (cred.kind !== "key") return no("script stake credentials are not supported on the test network");
      const parsed = parseAddress(w.rewardAddress);
      if (!parsed.ok || parsed.value.networkId !== networkId(this.network)) return no("a withdrawal is from another network's stake address", { rewardAddress: w.rewardAddress });
      const r = recordOf(cred.hash);
      if (!r.registered) return no("a withdrawal is from a stake address that is not registered", { rewardAddress: w.rewardAddress });
      if (w.amount !== r.rewards) return no("a withdrawal must take the account's whole reward balance", { rewardAddress: w.rewardAddress, balance: String(r.rewards), amount: String(w.amount) });
      r.rewards = 0n;
      withdrawn += w.amount;
    }
    let deposit = 0n;
    let refund = 0n;
    const epoch = this.#epochNow();
    const effects: { credential: string; cert: ChainCertificate | null }[] = [];
    for (const c of certs) {
      if (c.credential.kind !== "key") return no("script stake credentials are not supported on the test network");
      const credential = c.credential.hash;
      const rewardAddress = this.#rewardAddressOf(credential);
      const r = recordOf(credential);
      switch (c.type) {
        case "stakeRegistration": {
          if (r.registered) return no("the stake address is already registered", { rewardAddress });
          const amount = c.deposit ?? STAKE_KEY_DEPOSIT;
          if (amount !== STAKE_KEY_DEPOSIT) return no("the registration deposit is not the network's key deposit", { deposit: String(amount), keyDeposit: String(STAKE_KEY_DEPOSIT) });
          deposit += amount;
          r.registered = true;
          r.poolId = null;
          r.since = null;
          r.drep = null;
          effects.push({ credential, cert: { type: "registration", rewardAddress, poolId: null } });
          break;
        }
        case "stakeDeregistration": {
          if (!r.registered) return no("the stake address is not registered", { rewardAddress });
          const amount = c.refund ?? STAKE_KEY_DEPOSIT;
          if (amount !== STAKE_KEY_DEPOSIT) return no("the refund is not the deposit that was paid", { refund: String(amount), deposit: String(STAKE_KEY_DEPOSIT) });
          if (r.rewards !== 0n) return no("the stake address still has rewards: withdraw them first (in the same transaction is fine)", { rewardAddress, rewards: String(r.rewards) });
          refund += amount;
          r.registered = false;
          r.poolId = null;
          r.since = null;
          r.drep = null;
          effects.push({ credential, cert: { type: "deregistration", rewardAddress, poolId: null } });
          break;
        }
        case "stakeDelegation": {
          if (!r.registered) return no("the stake address is not registered: register it first (in the same transaction is fine)", { rewardAddress });
          const poolId = poolIdOf(c.poolKeyHash);
          const pool = this.#pools.get(poolId);
          if (!pool) return no("no such pool on the test network", { poolId });
          if (pool.retiringEpoch !== null && pool.retiringEpoch <= epoch) return no(`${pool.ticker} has retired`, { poolId });
          r.poolId = poolId;
          r.since = epoch + 2;
          effects.push({ credential, cert: { type: "delegation", rewardAddress, poolId } });
          break;
        }
        case "voteDelegation": {
          if (!r.registered) return no("the stake address is not registered", { rewardAddress });
          r.drep = drepText(c.drep);
          effects.push({ credential, cert: null });
          break;
        }
      }
    }
    for (const keyHash of stakeSignersOf(certs, withdrawals)) {
      if (!signed.has(keyHash)) return no("a stake certificate or withdrawal was not signed for by its stake key", { stakeKeyHash: keyHash });
    }
    return ok({
      deposit,
      refund,
      withdrawn,
      apply: () => {
        for (const [credential, r] of working) this.#stake.set(credential, r);
        return effects.flatMap((e) => (e.cert ? [e.cert] : []));
      },
    });
  }

  /** A stake account as a wallet reads it. */
  stakeAccountView(rewardAddress: string): StakeAccountView {
    this.#sync();
    const credential = this.#credential(rewardAddress);
    const record = this.#stake.get(credential);
    const addresses = [...this.#used].filter((address) => {
      const parsed = parseAddress(address);
      return parsed.ok && parsed.value.kind !== "reward" && parsed.value.stakeCredentialHex === credential;
    });
    const rewards = record?.rewards ?? 0n;
    return {
      rewardAddress: this.#rewardAddressOf(credential),
      registered: record?.registered ?? false,
      poolId: record?.registered ? record.poolId : null,
      rewards,
      drep: record?.registered ? (record.drep ?? null) : null,
      controlled: this.#stakeOf(credential) + rewards,
      addresses,
    };
  }

  /** The transactions touching any of these addresses, newest first, older than `before` (ms). */
  history(addresses: readonly string[], opts: { before?: number; limit?: number } = {}): TxHistoryItem[] {
    const want = new Set(addresses);
    const limit = Math.max(1, Math.min(opts.limit ?? 20, 100));
    const out: TxHistoryItem[] = [];
    for (let i = this.#txs.length - 1; i >= 0 && out.length < limit; i--) {
      const t = this.#txs[i]!;
      if (opts.before !== undefined && t.at >= opts.before) continue;
      if (!t.inputs.some((u) => want.has(u.address)) && !t.outputs.some((o) => want.has(o.address))) continue;
      out.push({
        hash: t.hash,
        at: t.at,
        block: t.block,
        inputs: t.inputs.map((u) => ({ address: u.address, assets: { ...u.assets } })),
        outputs: t.outputs.map((o) => ({ address: o.address, assets: { ...o.assets } })),
        fee: t.fee,
        certs: t.certificates.map((c) => ({ ...c })),
        withdrawals: (t.withdrawals ?? []).map((w) => ({ ...w })),
        mint: { ...t.mint },
      });
    }
    return out;
  }

  /** The slot, epoch and time now. */
  tip(): { slot: number; epoch: number; time: number; block: number } {
    this.#sync();
    const now = this.#now();
    const slot = this.#slotAt(now);
    return { slot, epoch: Math.floor(slot / EPOCH_SECONDS), time: now, block: Math.floor(slot / SLOTS_PER_BLOCK) };
  }

  /**
   * What a token is called, from CIP-25 metadata (label 721) in the mint that
   * made it — as an indexer reads it. The latest mint's metadata wins, as
   * CIP-25 says. `ticker` and `decimals` are read when present: CIP-25 has no
   * such fields, and a real network takes them from the token registry.
   */
  #learnCip25(auxData: Uint8Array, mint: Assets): void {
    const meta = decodeAuxiliaryData(auxData);
    if (!meta.ok) return;
    const cip25 = meta.value.get(721) as Record<string, Record<string, Record<string, unknown>>> | undefined;
    if (!cip25 || typeof cip25 !== "object") return;
    const text = (v: unknown): string | null => (typeof v === "string" ? v : Array.isArray(v) && v.every((x) => typeof x === "string") ? v.join("") : null);
    for (const unit of Object.keys(mint)) {
      if ((mint[unit] ?? 0n) <= 0n) continue;
      const policyId = unit.slice(0, 56);
      const assetNameHex = unit.slice(56);
      const byPolicy = cip25[policyId];
      if (!byPolicy || typeof byPolicy !== "object") continue;
      const entry = byPolicy[hexToAssetName(assetNameHex)] ?? byPolicy[assetNameHex];
      if (!entry || typeof entry !== "object") continue;
      const decimals = typeof entry["decimals"] === "bigint" ? Number(entry["decimals"]) : 0;
      const supply = this.#supply(unit).supply;
      const image = text(entry["image"]);
      this.registerAsset({
        unit,
        policyId,
        assetNameHex,
        name: text(entry["name"]) ?? hexToAssetName(assetNameHex),
        ticker: text(entry["ticker"]),
        decimals,
        kind: supply === 1n && decimals === 0 && entry["ticker"] === undefined ? "nft" : "token",
        image: image && /^(data:image\/|https:\/\/|ipfs:\/\/)/.test(image) ? image : null,
        description: text(entry["description"]),
      });
    }
  }

  /** Transactions, newest first — for the harness page. */
  transactions(limit = 100): TestnetTx[] {
    return this.#txs
      .slice(-limit)
      .reverse()
      .map((t) => ({ txHash: t.hash, at: t.at, kind: t.kind, inputs: t.inputs.length, outputs: t.outputs.map((o) => ({ address: o.address, assets: { ...o.assets } })), fee: t.fee }));
  }

  // --- AssetInfoReader ------------------------------------------------------------------

  async describe(units: readonly string[]): Promise<Map<string, AssetInfo>> {
    const out = new Map<string, AssetInfo>();
    for (const unit of units) {
      const info = this.#assets.get(unit);
      if (info) out.set(unit, { ...info });
    }
    return out;
  }

  /** Every address funded so far, with what it holds now — for the harness page. */
  holdings(): Map<string, Assets> {
    const out = new Map<string, Assets>([...this.#used].map((a) => [a, {}]));
    for (const utxo of this.#utxos.values()) {
      out.set(utxo.address, addAssets(out.get(utxo.address) ?? {}, utxo.assets));
    }
    for (const [address, assets] of out) if (isEmptyAssets(assets)) out.set(address, {});
    return out;
  }

  // --- ChainExplorer ---------------------------------------------------------------------

  /** Whose coin this is, as a person would say: the stake account for a base address, else the address. */
  #owner(address: string): string {
    const parsed = parseAddress(address);
    if (parsed.ok && parsed.value.kind === "base" && parsed.value.stakeCredentialHex) return this.#rewardAddressOf(parsed.value.stakeCredentialHex);
    return address;
  }

  #movement(tx: ChainTx): ExplorerMovement {
    const fromOwners = [...new Set(tx.inputs.map((u) => this.#owner(u.address)))];
    const fromSet = new Set(fromOwners);
    const to = new Map<string, Assets>();
    for (const o of tx.outputs) {
      const owner = this.#owner(o.address);
      if (fromSet.has(owner)) continue;
      to.set(owner, addAssets(to.get(owner) ?? {}, o.assets));
    }
    let moved = [...to.values()].reduce<Assets>((s, a) => addAssets(s, a), {});
    if (tx.kind === "return") moved = tx.inputs.reduce<Assets>((s, u) => addAssets(s, u.assets), {});
    return {
      from: fromOwners.map((owner) => ({ owner, label: this.labelOf(owner) })),
      to: [...to].map(([owner, assets]) => ({ owner, label: this.labelOf(owner), assets })),
      moved,
    };
  }

  #summaryOf(tx: ChainTx): ExplorerTxSummary {
    return {
      hash: tx.hash,
      at: tx.at,
      epoch: tx.epoch,
      slot: tx.slot,
      block: tx.block,
      kind: tx.kind,
      fee: tx.fee,
      inputs: tx.inputs.length,
      outputs: tx.outputs.length,
      movement: this.#movement(tx),
      mint: { ...tx.mint },
      note: tx.note,
    };
  }

  #pool(poolId: string | null): StakePool | undefined {
    return poolId ? this.#pools.get(poolId) : undefined;
  }

  async chainSummary(): Promise<ExplorerSummary> {
    this.#sync();
    const now = this.#now();
    const slot = this.#slotAt(now);
    const s = this.summary();
    return {
      network: this.network,
      epoch: Math.floor(slot / EPOCH_SECONDS),
      epochProgress: (slot % EPOCH_SECONDS) / EPOCH_SECONDS,
      epochLengthSeconds: EPOCH_SECONDS,
      tip: { block: Math.floor(slot / SLOTS_PER_BLOCK), slot, at: now },
      txCount: this.#txs.length,
      txsLast24h: this.#txs.filter((t) => t.at > now - DAY_MS).length,
      utxos: s.utxos,
      addressesUsed: s.addressesUsed,
      circulatingLovelace: s.totalLovelace,
      stakeRegistered: [...this.#stake.values()].filter((r) => r.registered).length,
      stakeDelegated: [...this.#stake.values()].filter((r) => r.registered && r.poolId).length,
      pools: s.pools,
      assets: s.assets,
      kind: "test",
    };
  }

  async latestTxs(limit: number, offset: number): Promise<{ txs: ExplorerTxSummary[]; total: number }> {
    const total = this.#txs.length;
    const end = Math.max(0, total - offset);
    const start = Math.max(0, end - limit);
    return { txs: this.#txs.slice(start, end).reverse().map((t) => this.#summaryOf(t)), total };
  }

  async txDetail(hash: string): Promise<ExplorerTx | null> {
    const tx = this.#txByHash.get(hash.toLowerCase());
    if (!tx) return null;
    return {
      ...this.#summaryOf(tx),
      blockHash: bytesToHex(blake2b(utf8Bytes(`cardafin-testnet-block-${tx.block}`), 32)),
      size: tx.size,
      deposit: tx.deposit,
      inputList: tx.inputs.map((u) => ({ txHash: u.txHash, outputIndex: u.outputIndex, address: u.address, label: this.labelOf(u.address), assets: { ...u.assets } })),
      outputList: tx.outputs.map((o, i) => ({ outputIndex: i, address: o.address, label: this.labelOf(o.address), assets: { ...o.assets }, spentBy: this.#spentBy.get(`${tx.hash}#${i}`) ?? null })),
      certificates: tx.certificates.map((c) => ({ ...c, label: this.labelOf(c.rewardAddress), poolTicker: this.#pool(c.poolId)?.ticker ?? null })),
    };
  }

  /** What each transaction did to a set of addresses: in less out, newest first. */
  #refs(touches: (address: string) => boolean, limit: number): { txs: ExplorerTxRef[]; count: number } {
    const out: ExplorerTxRef[] = [];
    let count = 0;
    for (let i = this.#txs.length - 1; i >= 0; i--) {
      const tx = this.#txs[i]!;
      let net: Assets = {};
      let hit = false;
      for (const u of tx.inputs) if (touches(u.address)) { hit = true; net = addAssets(net, neg(u.assets)); }
      for (const o of tx.outputs) if (touches(o.address)) { hit = true; net = addAssets(net, o.assets); }
      if (!hit) continue;
      count += 1;
      if (out.length < limit) out.push({ hash: tx.hash, at: tx.at, epoch: tx.epoch, block: tx.block, kind: tx.kind, net: cleaned(net), fee: tx.fee });
    }
    return { txs: out, count };
  }

  async addressDetail(address: string, limit: number): Promise<ExplorerAddress | null> {
    const parsed = parseAddress(address.trim());
    if (!parsed.ok || parsed.value.kind === "reward" || parsed.value.networkId !== networkId(this.network)) return null;
    const a = parsed.value;
    const utxos = [...this.#utxos.values()].filter((u) => u.address === a.bech32).map((u) => ({ txHash: u.txHash, outputIndex: u.outputIndex, assets: { ...u.assets } }));
    const { txs, count } = this.#refs((x) => x === a.bech32, limit);
    const scriptPayment = a.headerType <= 7 && a.headerType % 2 === 1;
    return {
      address: a.bech32,
      label: this.labelOf(a.bech32),
      kind: a.kind,
      paymentCredential: a.paymentCredentialHex ?? null,
      paymentIsScript: scriptPayment,
      stakeAddress: a.kind === "base" && a.stakeCredentialHex ? this.#rewardAddressOf(a.stakeCredentialHex) : null,
      used: this.#used.has(a.bech32),
      balance: utxos.reduce<Assets>((s, u) => addAssets(s, u.assets), {}),
      utxos,
      txs,
      txCount: count,
    };
  }

  async stakeDetail(rewardAddress: string, limit: number): Promise<ExplorerStake | null> {
    const parsed = parseAddress(rewardAddress.trim());
    if (!parsed.ok || parsed.value.kind !== "reward" || !parsed.value.stakeCredentialHex || parsed.value.networkId !== networkId(this.network)) return null;
    const credential = parsed.value.stakeCredentialHex;
    const reward = this.#rewardAddressOf(credential);
    const state = await this.getStakeAccount(reward);
    const mine = (address: string) => {
      const p = parseAddress(address);
      return p.ok && p.value.kind === "base" && p.value.stakeCredentialHex === credential;
    };
    const holdings = this.holdings();
    const addresses = [...this.#used].filter(mine).map((address) => ({
      address,
      label: this.labelOf(address),
      balance: holdings.get(address) ?? {},
      utxos: [...this.#utxos.values()].filter((u) => u.address === address).length,
    }));
    const { txs, count } = this.#refs(mine, limit);
    const certificates = this.#txs
      .flatMap((t) => t.certificates.filter((c) => c.rewardAddress === reward).map((c) => ({ txHash: t.hash, at: t.at, epoch: t.epoch, type: c.type, poolId: c.poolId, poolTicker: this.#pool(c.poolId)?.ticker ?? null })))
      .reverse();
    return {
      rewardAddress: reward,
      label: this.labelOf(reward),
      stakeCredential: credential,
      registered: state.registered,
      poolId: state.poolId,
      poolTicker: this.#pool(state.poolId)?.ticker ?? null,
      delegatedSinceEpoch: state.delegatedSinceEpoch,
      rewards: state.rewardsLovelace,
      addresses,
      total: addresses.reduce<Assets>((s, a) => addAssets(s, a.balance), {}),
      txs,
      txCount: count,
      certificates,
    };
  }

  #assetInfo(unit: string): ExplorerAssetInfo {
    const info = this.#assets.get(unit);
    const policyId = unit.slice(0, 56);
    const assetNameHex = unit.slice(56);
    return {
      unit,
      policyId,
      assetNameHex,
      fingerprint: unitFingerprint(unit),
      name: info?.name ?? (assetNameHex ? hexToAssetName(assetNameHex) : null),
      ticker: info?.ticker ?? null,
      decimals: info?.decimals ?? 0,
      kind: info?.kind ?? "unknown",
      image: info?.image ?? null,
      description: info?.description ?? null,
    };
  }

  /** Every unit that exists or ever did: registered, or seen in a transaction. */
  #allUnits(): string[] {
    const units = new Set(this.#assets.keys());
    for (const t of this.#txs) {
      for (const o of t.outputs) for (const k of Object.keys(o.assets)) if (k !== "lovelace") units.add(k);
      for (const k of Object.keys(t.mint)) units.add(k);
    }
    return [...units];
  }

  #supply(unit: string): { supply: bigint; holders: Map<string, bigint> } {
    const holders = new Map<string, bigint>();
    let supply = 0n;
    for (const u of this.#utxos.values()) {
      const q = u.assets[unit];
      if (!q) continue;
      supply += q;
      holders.set(u.address, (holders.get(u.address) ?? 0n) + q);
    }
    return { supply, holders };
  }

  async assetDetail(unitOrFingerprint: string, limit: number): Promise<ExplorerAsset | null> {
    const q = unitOrFingerprint.trim().toLowerCase();
    const unit = q.startsWith("asset1") ? this.#allUnits().find((u) => unitFingerprint(u) === q) : this.#allUnits().find((u) => u === q);
    if (!unit) return null;
    const { supply, holders } = this.#supply(unit);
    const ranked = [...holders].sort((a, b) => (b[1] > a[1] ? 1 : b[1] < a[1] ? -1 : 0));
    const txs: ExplorerAsset["txs"] = [];
    let txCount = 0;
    const mints: ExplorerAsset["mints"] = [];
    for (let i = this.#txs.length - 1; i >= 0; i--) {
      const t = this.#txs[i]!;
      const minted = t.mint[unit];
      if (minted) mints.push({ txHash: t.hash, at: t.at, quantity: minted });
      const out = t.outputs.reduce((n, o) => n + (o.assets[unit] ?? 0n), 0n);
      const inn = t.inputs.reduce((n, u) => n + (u.assets[unit] ?? 0n), 0n);
      if (!minted && out === 0n && inn === 0n) continue;
      txCount += 1;
      // What changed hands: outputs to someone who did not spend in it (or, for a mint or burn, that).
      const senders = new Set(t.inputs.map((u) => this.#owner(u.address)));
      const handedOver = t.outputs.filter((o) => !senders.has(this.#owner(o.address))).reduce((n, o) => n + (o.assets[unit] ?? 0n), 0n);
      const moved = handedOver > 0n ? handedOver : minted ? (minted < 0n ? -minted : minted) : t.kind === "return" ? inn : 0n;
      if (txs.length < limit) txs.push({ hash: t.hash, at: t.at, epoch: t.epoch, kind: t.kind, moved });
    }
    return {
      ...this.#assetInfo(unit),
      supply,
      holders: ranked.slice(0, limit).map(([address, quantity]) => ({ address, label: this.labelOf(address), quantity })),
      holderCount: holders.size,
      mints,
      txs,
      txCount,
    };
  }

  async assetList(): Promise<(ExplorerAssetInfo & { supply: bigint; holderCount: number })[]> {
    return this.#allUnits().map((unit) => {
      const { supply, holders } = this.#supply(unit);
      return { ...this.#assetInfo(unit), supply, holderCount: holders.size };
    });
  }

  async poolList(): Promise<ExplorerPool[]> {
    this.#sync();
    return [...this.#pools.values()].map((p) => ({
      ...p,
      delegators: [...this.#stake]
        .filter(([, r]) => r.registered && r.poolId === p.poolId)
        .map(([credential, r]) => {
          const rewardAddress = this.#rewardAddressOf(credential);
          return { rewardAddress, label: this.labelOf(rewardAddress), since: r.since, stakeLovelace: this.#stakeOf(credential) };
        }),
    }));
  }

  async search(query: string): Promise<ExplorerHit[]> {
    const q = query.trim();
    const lower = q.toLowerCase();
    if (q === "") return [];
    const hits: ExplorerHit[] = [];
    if (/^[0-9a-f]{64}$/.test(lower) && this.#txByHash.has(lower)) hits.push({ kind: "tx", id: lower, label: null });
    if (/^(addr|addr_test)1/.test(lower)) {
      const a = parseAddress(lower);
      if (a.ok && a.value.networkId === networkId(this.network)) hits.push({ kind: "address", id: a.value.bech32, label: this.labelOf(a.value.bech32) });
    }
    if (/^(stake|stake_test)1/.test(lower)) {
      const a = parseAddress(lower);
      if (a.ok && a.value.kind === "reward" && a.value.networkId === networkId(this.network)) hits.push({ kind: "stake", id: a.value.bech32, label: this.labelOf(a.value.bech32) });
    }
    if (lower.startsWith("pool1") && this.#pools.has(lower)) hits.push({ kind: "pool", id: lower, label: this.#pools.get(lower)!.ticker });
    const units = this.#allUnits();
    if (lower.startsWith("asset1")) {
      const unit = units.find((u) => unitFingerprint(u) === lower);
      if (unit) hits.push({ kind: "asset", id: unit, label: this.#assetInfo(unit).name });
    }
    if (/^[0-9a-f]{56,120}$/.test(lower)) {
      for (const unit of units) if (unit === lower || (lower.length === 56 && unit.startsWith(lower))) hits.push({ kind: "asset", id: unit, label: this.#assetInfo(unit).name });
    }
    if (hits.length > 0 || q.length < 2) return hits;
    // Words: tickers and names of assets and pools, and the network's own labels.
    for (const p of this.#pools.values()) {
      if (p.ticker.toLowerCase() === lower || p.name.toLowerCase().includes(lower)) hits.push({ kind: "pool", id: p.poolId, label: `${p.ticker} · ${p.name}` });
    }
    for (const unit of units) {
      const info = this.#assetInfo(unit);
      if (info.ticker?.toLowerCase() === lower || info.name?.toLowerCase().includes(lower)) hits.push({ kind: "asset", id: unit, label: info.ticker ? `${info.ticker} · ${info.name}` : info.name });
    }
    const labelled: ExplorerHit[] = [];
    for (const [key, label] of this.#labels) {
      if (!label.toLowerCase().includes(lower)) continue;
      const kind = key.startsWith("stake") ? "stake" : key.startsWith("pool1") ? "pool" : "address";
      labelled.push({ kind, id: key, label });
    }
    // A name finds the person's stake accounts; their many addresses are one click further, on the account.
    const people = new Set(labelled.filter((h) => h.kind === "stake").map((h) => h.label));
    const person = (label: string | null) => (label ?? "").replace(/ · (enterprise )?(receive|change) \d+$/, "");
    const isBase = (address: string) => {
      const parsed = parseAddress(address);
      return parsed.ok && parsed.value.kind === "base";
    };
    hits.push(...labelled.filter((h) => h.kind !== "address" || !isBase(h.id) || !people.has(person(h.label))));
    // Stake accounts before their addresses: the account is what a person means by a name.
    const order = { pool: 0, asset: 1, stake: 2, tx: 3, address: 4 } as const;
    return hits.sort((a, b) => order[a.kind] - order[b.kind]).slice(0, 40);
  }

  // --- saving and restoring ----------------------------------------------------------------

  /** The whole chain as JSON-safe data (bigints as "123n"). */
  snapshot(): unknown {
    const data = {
      version: SNAPSHOT_VERSION,
      network: this.network,
      genesis: this.#genesis,
      rewardedEpoch: this.#rewardedEpoch,
      counter: this.#counter,
      used: [...this.#used],
      stake: [...this.#stake],
      pools: [...this.#pools.values()],
      assets: [...this.#assets.values()],
      txs: this.#txs,
      labels: [...this.#labels],
    };
    return JSON.parse(JSON.stringify(data, (_k, v) => (typeof v === "bigint" ? `${v}n` : v)));
  }

  /** A chain saved by `snapshot()`, or null if it is from another version or network. */
  static restore(saved: unknown, opts: TestnetOptions = {}): Testnet | null {
    const data = JSON.parse(JSON.stringify(saved), (_k, v) => (typeof v === "string" && /^-?\d+n$/.test(v) ? BigInt(v.slice(0, -1)) : v)) as {
      version: number;
      network: Network;
      genesis: number;
      rewardedEpoch: number;
      counter: number;
      used: string[];
      stake: [string, StakeRecord][];
      pools: StakePool[];
      assets: AssetInfo[];
      txs: ChainTx[];
      labels: [string, string][];
    };
    if (data?.version !== SNAPSHOT_VERSION) return null;
    const net = new Testnet(data.network, opts);
    net.#genesis = data.genesis;
    net.#rewardedEpoch = data.rewardedEpoch;
    net.#counter = data.counter;
    for (const p of data.pools) net.#pools.set(p.poolId, p);
    for (const a of data.assets) net.#assets.set(a.unit, a);
    for (const [k, r] of data.stake) net.#stake.set(k, r);
    for (const [k, l] of data.labels) net.#labels.set(k, l);
    for (const tx of data.txs) {
      for (const input of tx.inputs) {
        net.#utxos.delete(utxoRef(input));
        net.#spentBy.set(utxoRef(input), tx.hash);
      }
      tx.outputs.forEach((o, i) => net.#utxos.set(`${tx.hash}#${i}`, { txHash: tx.hash, outputIndex: i, address: o.address, assets: o.assets }));
      net.#txs.push(tx);
      net.#txByHash.set(tx.hash, tx);
    }
    for (const a of data.used) net.#used.add(a);
    net.#changed = 0;
    return net;
  }
}
