// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Sending money to a person: by username, by email, or to an address.
// Decided in web/drafts/payments-plan.html; in short —
//
//   * Payments to a profile land in its INBOX: an account used for nothing
//     else, one fresh enterprise address per payment (no stake part, a new
//     payment key every time), so no payer can see the recipient's other
//     money or link two payments. 100 per inbox account, then the next.
//   * An address is revealed only inside the transaction a signed-in payer,
//     whose wallet holds the funds, is about to sign; one per payment, and
//     never used again if they walk away (expired after 15 minutes).
//   * Limits: a payer has at most 5 payments open; a person can have at most
//     20 unfinished payments to them at once.
//   * Only people on cardafin who can receive can be paid by username or
//     email: an email with no profile, or a profile with no wallet yet, is
//     refused — nothing waits, and no one is invited.
//   * The payer's wallet signs (CIP-30 signTx); cardafin submits. Notes stay
//     off chain.
//
// The same machinery moves money between one's own accounts: the inbox
// drain and the tidy-up.

import { validateAddress } from "../../core/address.ts";
import type { Assets } from "../../core/assets.ts";
import { LOVELACE, lovelaceOf, nativeAssetsOf, validateUnit } from "../../core/assets.ts";
import { fail } from "../../core/errors.ts";
import type { Network } from "../../core/network.ts";
import type { Result } from "../../core/result.ts";
import { ok } from "../../core/result.ts";
import { encodeTx, witnessesFrom } from "../../core/tx.ts";
import type { BuiltTx } from "../../core/tx-build.ts";
import { buildTx, SWEEP_BATCH } from "../../core/tx-build.ts";
import { bytesToHex, hexToBytes } from "../../core/assets.ts";
import type { Clock } from "../../ports/clock.ts";
import type { Mailer } from "../../ports/mailer.ts";
import type { PeopleDirectory, Person } from "../../ports/people.ts";
import type { AccountLinkStore, Session } from "../../ports/sessions.ts";
import type { AssetInfo } from "../../ports/asset-info.ts";
import type { ChainPorts } from "../types.ts";
import type { PaymentRecord, ReceiveSettings, SqlPaymentStore } from "./payments-store.ts";
import type { AccountsService } from "./service.ts";
import { INBOX_SIZE } from "./service.ts";
import type { StakeAccountRecord } from "./store.ts";

export const OPEN_FOR_MS = 15 * 60 * 1000;
export const MAX_OPEN_PER_PAYER = 5;
export const MAX_OPEN_PER_RECIPIENT = 20;
/** When an inbox has handed out this many, it is time to line up the next account. */
export const INBOX_NUDGE_AT = 80;

export type PaymentsDeps = {
  payments: SqlPaymentStore;
  accounts: AccountsService;
  links: AccountLinkStore;
  people?: PeopleDirectory;
  chain: ChainPorts;
  mailer?: Mailer;
  network: Network;
  clock: Clock;
};

export type Recipient = { username: string } | { email: string } | { address: string } | { account: string };

export type QuoteSummary = {
  to: { label: string; displayName: string | null; via: PaymentRecord["recipientVia"]; oneTime: boolean };
  /** Exactly what the recipient gets, min-ada included. */
  sends: Record<string, string>;
  minAdaAdded: string;
  fee: string;
  /** What the pay-from account keeps. */
  change: Record<string, string>;
  payFrom: { rewardAddress: string; accountIndex: number | null; lovelace: string };
  warning: string | null;
  assets: { unit: string; name: string; ticker: string | null; decimals: number; kind: "token" | "nft" }[];
};

export type Quote = { id: string; status: "open"; txHex: string; expiresAt: number; summary: QuoteSummary };

export type AccountChoice = { rewardAddress: string; accountIndex: number | null; walletId: string; walletName: string; walletLabel: string | null; hasKey: boolean; linked: boolean };

export type ReceivingView = {
  settings: ReceiveSettings;
  /** Where payments to you go now, and whether they arrive privately (one-time addresses). */
  receiveInto: { rewardAddress: string; accountIndex: number | null; walletName: string; private: boolean; hasKey: boolean } | null;
  /** The account you pay from unless you pick another: the last one used. */
  payFrom: { rewardAddress: string; accountIndex: number | null } | null;
  /** Your accounts, as choices. */
  accounts: AccountChoice[];
  inbox: { rewardAddress: string; accountIndex: number | null; handedOut: number; size: number; linked: boolean } | null;
  canReceive: boolean;
  attemptsToday: number;
};

export type ActivityItem = {
  id: string;
  kind: PaymentRecord["kind"];
  direction: "sent" | "received" | "self";
  status: PaymentRecord["status"];
  /** The other side, as this person may see it. */
  counterpart: string;
  assets: Record<string, string>;
  note: string | null;
  txHash: string | null;
  fee: string | null;
  createdAt: number;
  paidAt: number | null;
};

/** One line of news for a wallet: a payment received, or money waiting on a one-time address. */
export type NotificationItem = {
  id: string;
  kind: "received" | "waiting";
  at: number;
  /** "@username", "someone", or null for an address you took to share yourself. */
  from: string | null;
  assets: Record<string, string>;
  note: string | null;
  txHash: string | null;
  text: string;
  /** A page of the site, relative to it. */
  href: string;
};

const stringify = (a: Assets): Record<string, string> => Object.fromEntries(Object.entries(a).map(([k, v]) => [k, v.toString()]));

function parseAmounts(input: Record<string, unknown>): Result<Assets> {
  const out: Assets = {};
  for (const [unit, raw] of Object.entries(input)) {
    if (unit !== LOVELACE) {
      const v = validateUnit(unit);
      if (!v.ok) return v;
    }
    if (typeof raw !== "string" || !/^[0-9]{1,20}$/.test(raw)) return fail("INVALID_AMOUNT", `${unit}: an amount is a whole number of the smallest unit, as a string`, { field: unit });
    const q = BigInt(raw);
    if (q > 0n) out[unit] = q;
  }
  if (Object.keys(out).length === 0) return fail("INVALID_AMOUNT", "send something: some ada, or a token");
  return ok(out);
}

export class PaymentsService {
  readonly #d: PaymentsDeps;

  constructor(deps: PaymentsDeps) {
    this.#d = deps;
  }

  #now(): number {
    return this.#d.clock.now();
  }

  // --- finding people ---------------------------------------------------------------------------

  /**
   * What the payer typed, understood: an address (checked), an email (never
   * looked up here — that would tell anyone who is a member), or usernames
   * starting with it, among people who can be found by username.
   */
  async search(session: Session, q: string): Promise<{ kind: "address" | "email" | "username" | "none"; people: { username: string; displayName: string | null }[]; address?: { valid: boolean; reason?: string } }> {
    const text = q.trim();
    if (/^(addr|addr_test)1/.test(text)) {
      const v = validateAddress(text, this.#d.network);
      return { kind: "address", people: [], address: v.ok ? { valid: true } : { valid: false, reason: v.error.message } };
    }
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) return { kind: "email", people: [] };
    const prefix = text.replace(/^@/, "").toLowerCase();
    if (!this.#d.people || prefix.length < 2) return { kind: prefix ? "username" : "none", people: [] };
    const found = await this.#d.people.searchUsernames(prefix, 8);
    const people = [];
    for (const p of found) {
      if (p.accountId === session.accountId) continue;
      if (!(await this.#d.payments.settings(p.accountId)).findByUsername) continue;
      // Only people who can be paid: someone with no wallet yet is not offered.
      if (!(await this.#canReceive(p.accountId))) continue;
      people.push({ username: p.username, displayName: p.displayName });
    }
    return { kind: "username", people };
  }

  // --- receiving ----------------------------------------------------------------------------------
  //
  // Nothing to set up. Payments to a person go to the account they chose
  // last ("receive into"), or their main account. If that wallet shared a
  // spare, unused account, the payment arrives privately — a one-time
  // enterprise address in that spare (the inbox). If not, it arrives at the
  // account's next address, or, for an account cardafin has no key for, at
  // an address its wallet gave or one it already uses. It never fails for
  // want of configuration.

  async #records(ownerId: string): Promise<StakeAccountRecord[]> {
    return (await this.#d.accounts.records(ownerId)).sort((a, b) => (a.accountIndex ?? 1e9) - (b.accountIndex ?? 1e9));
  }

  /** The account paid into, or from, when none is chosen: the first that signs you in, else the first with a key, else the first. */
  async #mainAccount(ownerId: string, exclude: ReadonlySet<string> = new Set()): Promise<StakeAccountRecord | undefined> {
    const active = (await this.#records(ownerId)).filter((r) => r.status === "active" && !exclude.has(r.rewardAddress));
    for (const r of active) if (await this.#d.accounts.isLinked(ownerId, r.rewardAddress)) return r;
    return active.find((r) => r.accountKeyHex) ?? active[0];
  }

  /** Where payments to this person go: their choice, else their main account (never the inbox itself). */
  async #receiveInto(ownerId: string): Promise<StakeAccountRecord | undefined> {
    const settings = await this.#d.payments.settings(ownerId);
    const records = await this.#records(ownerId);
    const chosen = records.find((r) => r.rewardAddress === settings.receiveRewardAddress && r.status === "active");
    return chosen ?? (await this.#mainAccount(ownerId, new Set(settings.inboxRewardAddress ? [settings.inboxRewardAddress] : [])));
  }

  /**
   * The private inbox for payments into `target`: a spare account of the
   * same wallet — with a key, never used, not one that signs in — with
   * slots left. The current one while it lasts, then the next spare.
   */
  async #inboxFor(ownerId: string, target: StakeAccountRecord, settings: ReceiveSettings): Promise<StakeAccountRecord | undefined> {
    const records = await this.#records(ownerId);
    const sameWallet = records.filter((r) => r.groupId === target.groupId && r.rewardAddress !== target.rewardAddress && r.accountKeyHex);
    const current = sameWallet.find((r) => r.rewardAddress === settings.inboxRewardAddress);
    if (current && (await this.#d.payments.allocated(current.rewardAddress)).length < INBOX_SIZE) return current;
    for (const r of sameWallet) {
      if ((await this.#d.payments.allocated(r.rewardAddress)).length > 0) continue;
      if (await this.#d.accounts.isLinked(ownerId, r.rewardAddress)) continue;
      if (await this.#d.accounts.isUnused(r.rewardAddress)) return r;
    }
    return undefined;
  }

  /** Where a payment to this person would land now. Nothing is handed out here. */
  async #destination(ownerId: string): Promise<
    | { kind: "one-time"; target: StakeAccountRecord; inbox: StakeAccountRecord }
    | { kind: "account"; target: StakeAccountRecord; address: string }
    | undefined
  > {
    const settings = await this.#d.payments.settings(ownerId);
    const target = await this.#receiveInto(ownerId);
    if (!target) return undefined;
    if (settings.mode === "inbox") {
      const inbox = await this.#inboxFor(ownerId, target, settings);
      if (inbox) return { kind: "one-time", target, inbox };
    }
    if (target.accountKeyHex) {
      const spend = await this.#d.accounts.spendable(ownerId, target.rewardAddress);
      if (spend.ok && spend.value.nextReceive) return { kind: "account", target, address: spend.value.nextReceive };
    }
    if (settings.receiveAddress && this.#d.accounts.belongsTo(target.rewardAddress, settings.receiveAddress)) {
      return { kind: "account", target, address: settings.receiveAddress };
    }
    const [known] = await this.#d.chain.accounts.getAccountAddresses(target.rewardAddress);
    return known ? { kind: "account", target, address: known } : undefined;
  }

  async #canReceive(ownerId: string): Promise<boolean> {
    return (await this.#destination(ownerId)) !== undefined;
  }

  /** Take the next one-time slot in an inbox (and make that inbox the current one). */
  async #takeSlot(ownerId: string, inbox: StakeAccountRecord, record: Omit<PaymentRecord, "inboxIndex">): Promise<{ record: PaymentRecord; address: string }> {
    const settings = await this.#d.payments.settings(ownerId);
    if (settings.inboxRewardAddress !== inbox.rewardAddress) {
      await this.#d.payments.saveSettings({ ...settings, inboxRewardAddress: inbox.rewardAddress }, this.#now());
      await this.#d.accounts.markActive(ownerId, inbox.rewardAddress);
    }
    const stored = await this.#d.payments.insert({ ...record, inboxRewardAddress: inbox.rewardAddress });
    return { record: stored, address: this.#d.accounts.inboxAddress(inbox, stored.inboxIndex!) };
  }

  /** Your accounts, as choices: which to pay with, which to receive into. */
  async #choices(ownerId: string, inbox: string | null): Promise<AccountChoice[]> {
    const wallets = new Map((await this.#d.accounts.groupsOf(ownerId)).map((g) => [g.id, g]));
    const out = [];
    for (const r of await this.#records(ownerId)) {
      if (r.status !== "active" || r.rewardAddress === inbox) continue;
      const g = wallets.get(r.groupId);
      out.push({ rewardAddress: r.rewardAddress, accountIndex: r.accountIndex, walletId: r.groupId, walletName: g?.name ?? "Wallet", walletLabel: r.sourceWallet, hasKey: r.accountKeyHex !== null, linked: await this.#d.accounts.isLinked(ownerId, r.rewardAddress) });
    }
    return out;
  }

  async settings(session: Session): Promise<ReceivingView> {
    const owner = session.accountId;
    const settings = await this.#d.payments.settings(owner);
    const dest = await this.#destination(owner);
    const target = dest?.target ?? (await this.#receiveInto(owner));
    const accounts = await this.#choices(owner, settings.inboxRewardAddress);
    const records = await this.#records(owner);
    const inboxRecord = dest?.kind === "one-time" ? dest.inbox : records.find((r) => r.rewardAddress === settings.inboxRewardAddress);
    const payFromRecord = records.find((r) => r.rewardAddress === settings.payFromRewardAddress && r.status === "active") ?? (await this.#mainAccount(owner, new Set(settings.inboxRewardAddress ? [settings.inboxRewardAddress] : [])));
    const targetChoice = accounts.find((a) => a.rewardAddress === target?.rewardAddress);
    return {
      settings,
      receiveInto: target && targetChoice ? { rewardAddress: target.rewardAddress, accountIndex: target.accountIndex, walletName: targetChoice.walletName, private: dest?.kind === "one-time", hasKey: target.accountKeyHex !== null } : null,
      payFrom: payFromRecord ? { rewardAddress: payFromRecord.rewardAddress, accountIndex: payFromRecord.accountIndex } : null,
      accounts,
      inbox: inboxRecord
        ? { rewardAddress: inboxRecord.rewardAddress, accountIndex: inboxRecord.accountIndex, handedOut: (await this.#d.payments.allocated(inboxRecord.rewardAddress)).length, size: INBOX_SIZE, linked: await this.#d.accounts.isLinked(owner, inboxRecord.rewardAddress) }
        : null,
      canReceive: dest !== undefined,
      attemptsToday: await this.#d.payments.abandonedTo(owner, this.#now() - 24 * 3600 * 1000),
    };
  }

  async saveSettings(session: Session, patch: Partial<Omit<ReceiveSettings, "ownerId">>): Promise<Result<ReceiveSettings>> {
    const owner = session.accountId;
    const current = await this.#d.payments.settings(owner);
    const records = await this.#records(owner);
    const mine = (reward: string | null | undefined) => records.find((x) => x.rewardAddress === reward);
    if (patch.inboxRewardAddress !== undefined && patch.inboxRewardAddress !== null && patch.inboxRewardAddress !== current.inboxRewardAddress) {
      const r = mine(patch.inboxRewardAddress);
      if (!r?.accountKeyHex) return fail("INVALID_REQUEST", "an inbox must be an account of yours whose key cardafin has", { field: "inboxRewardAddress" });
      if (!(await this.#d.accounts.isUnused(r.rewardAddress)) && (await this.#d.payments.allocated(r.rewardAddress)).length === 0) {
        return fail("INVALID_REQUEST", "an inbox must be an account used for nothing else: this one has been used", { field: "inboxRewardAddress", reason: "used" });
      }
    }
    for (const k of ["payFromRewardAddress", "receiveRewardAddress"] as const) {
      if (patch[k] && !mine(patch[k])) return fail("INVALID_REQUEST", "that account is not on your profile", { field: k });
    }
    const next: ReceiveSettings = { ...current, ...patch, ownerId: owner };
    if (patch.receiveAddress) {
      const into = next.receiveRewardAddress ?? (await this.#receiveInto(owner))?.rewardAddress;
      if (!into || !this.#d.accounts.belongsTo(into, patch.receiveAddress)) {
        return fail("INVALID_REQUEST", "your wallet gave an address of a different account: switch it to the account you want to receive into, then try again", { field: "receiveAddress", reason: "other-account" });
      }
    }
    if (next.mode !== "inbox" && next.mode !== "open") return fail("INVALID_REQUEST", "mode is inbox or open", { field: "mode" });
    if (next.whoCanPay !== "anyone" && next.whoCanPay !== "paid-before") return fail("INVALID_REQUEST", "whoCanPay is anyone or paid-before", { field: "whoCanPay" });
    const saved = await this.#d.payments.saveSettings(next, this.#now());
    if (saved.inboxRewardAddress && patch.inboxRewardAddress) await this.#d.accounts.markActive(owner, saved.inboxRewardAddress);
    return ok(saved);
  }

  /**
   * An address to give someone, for money into `rewardAddress` (remembered
   * as your choice), or into your usual account: a one-time address when
   * that wallet has a spare account, else the account's own next address.
   * For an account cardafin has no key for and has never seen used, the
   * page asks the wallet for one (reason "need-wallet-address").
   */
  async receiveAddress(session: Session, input: { rewardAddress?: string; walletAddress?: string } = {}): Promise<Result<{ address: string; oneTime: boolean; rewardAddress: string; accountIndex: number | null; index: number | null }>> {
    const owner = session.accountId;
    if (input.rewardAddress || input.walletAddress) {
      const saved = await this.saveSettings(session, {
        ...(input.rewardAddress ? { receiveRewardAddress: input.rewardAddress } : {}),
        ...(input.walletAddress ? { receiveAddress: input.walletAddress } : {}),
      });
      if (!saved.ok) return saved;
    }
    const dest = await this.#destination(owner);
    if (!dest) {
      const target = await this.#receiveInto(owner);
      if (!target) return fail("INVALID_REQUEST", "add a wallet to receive into", { reason: "no-wallet" });
      return fail("INVALID_REQUEST", "cardafin does not know an address of this account yet: your wallet can give one", { reason: "need-wallet-address", rewardAddress: target.rewardAddress });
    }
    if (dest.kind === "account") return ok({ address: dest.address, oneTime: false, rewardAddress: dest.target.rewardAddress, accountIndex: dest.target.accountIndex, index: null });
    const taken = await this.#takeSlot(owner, dest.inbox, {
      ...this.#blank(owner),
      kind: "receive",
      recipientId: owner,
      recipientVia: "self",
      recipientLabel: "shared by you",
      status: "shared",
    });
    await this.#d.payments.update(taken.record.id, { toAddress: taken.address });
    return ok({ address: taken.address, oneTime: true, rewardAddress: dest.target.rewardAddress, accountIndex: dest.inbox.accountIndex, index: taken.record.inboxIndex });
  }

  /** The coins an account can spend, for choosing them by hand. */
  async coins(session: Session, rewardAddress: string, changeAddress?: string): Promise<Result<{ coins: { ref: string; address: string; lovelace: string; assets: Record<string, string> }[] }>> {
    const spend = await this.#d.accounts.spendable(session.accountId, rewardAddress, changeAddress ? { changeAddress } : {});
    if (!spend.ok) return spend;
    return ok({
      coins: spend.value.utxos
        .map((u) => ({ ref: `${u.txHash}#${u.outputIndex}`, address: u.address, lovelace: (u.assets[LOVELACE] ?? 0n).toString(), assets: stringify(nativeAssetsOf(u.assets)) }))
        .sort((a, b) => (BigInt(b.lovelace) > BigInt(a.lovelace) ? 1 : -1)),
    });
  }

  #blank(payerId: string): Omit<PaymentRecord, "inboxIndex"> {
    return {
      id: this.#d.payments.newId(),
      kind: "payment",
      payerId,
      payFrom: null,
      recipientId: null,
      recipientVia: "address",
      recipientLabel: "",
      recipientEmail: null,
      toAddress: null,
      inboxRewardAddress: null,
      assets: {},
      note: null,
      status: "open",
      bodyHex: null,
      fee: null,
      txHash: null,
      createdAt: this.#now(),
      expiresAt: null,
      paidAt: null,
    };
  }

  // --- paying -------------------------------------------------------------------------------------

  async #emailOf(accountId: string): Promise<string | undefined> {
    const account = await this.#d.links.get(accountId);
    const ref = account?.credentials.find((c) => c.ref.kind === "email")?.ref;
    return ref?.kind === "email" ? ref.email : undefined;
  }

  async #personByEmail(email: string): Promise<Person | undefined> {
    const account = await this.#d.links.findByCredential({ kind: "email", email: email.toLowerCase() });
    if (!account || !this.#d.people) return undefined;
    return this.#d.people.get(account.accountId);
  }

  async #describe(assets: Assets): Promise<QuoteSummary["assets"]> {
    const units = Object.keys(nativeAssetsOf(assets));
    const info: Map<string, AssetInfo> = units.length ? await this.#d.chain.assets.describe(units) : new Map();
    return units.map((unit) => {
      const i = info.get(unit);
      return { unit, name: i?.name ?? unit.slice(56), ticker: i?.ticker ?? null, decimals: i?.decimals ?? 0, kind: i?.kind ?? (assets[unit] === 1n ? "nft" : "token") };
    });
  }

  /**
   * Start a payment. Resolves the recipient, checks the rules, hands out a
   * one-time address (for a person) and builds the transaction for the
   * payer's wallet to sign. Someone who is not on cardafin, or cannot
   * receive yet, is refused: nothing waits.
   */
  async quote(
    session: Session,
    input: { to: Recipient; amounts: Record<string, unknown>; payFrom?: string; note?: string; changeAddress?: string; coins?: string[] },
  ): Promise<Result<Quote>> {
    const payer = session.accountId;
    await this.#d.payments.expireStale(this.#now());
    const amounts = parseAmounts(input.amounts);
    if (!amounts.ok) return amounts;
    const note = input.note?.trim().slice(0, 280) || null;
    if ((await this.#d.payments.countOpenByPayer(payer)) >= MAX_OPEN_PER_PAYER) {
      return fail("RATE_LIMITED", "you have several payments waiting for your signature: finish or cancel one first", { reason: "payer-open" });
    }

    // Who, and where it lands.
    let recipient: Person | undefined;
    let via: PaymentRecord["recipientVia"];
    let label: string;
    let email: string | null = null;
    /** A transfer between the payer's own accounts: where it lands. */
    let ownTarget: { rewardAddress: string; address: string | null } | undefined;
    if ("account" in input.to) {
      via = "self";
      const target = input.to.account;
      const records = await this.#d.accounts.records(payer);
      const record = records.find((r) => r.rewardAddress === target);
      if (!record) return fail("INVALID_REQUEST", "that account is not on your profile", { field: "to" });
      if (input.payFrom === target) return fail("INVALID_REQUEST", "choose a different account to move it to", { field: "to" });
      const group = (await this.#d.accounts.groupsOf(payer)).find((g) => g.id === record.groupId);
      label = `${group?.name ?? "Wallet"} · Account ${record.accountIndex ?? "?"}`;
      const to = await this.#d.accounts.spendable(payer, target);
      if (!to.ok) return to;
      ownTarget = { rewardAddress: target, address: to.value.nextReceive ?? to.value.changeAddress };
      if (!ownTarget.address) return fail("INVALID_REQUEST", "cardafin knows no address of that account yet: receive something into it first, or connect its wallet again", { reason: "need-wallet-address" });
    } else if ("address" in input.to) {
      const v = validateAddress(input.to.address.trim(), this.#d.network);
      if (!v.ok) return v;
      via = "address";
      label = v.value.bech32;
    } else if ("username" in input.to) {
      via = "username";
      const name = input.to.username.replace(/^@/, "").toLowerCase();
      recipient = this.#d.people ? await this.#d.people.byUsername(name) : undefined;
      if (!recipient || !(await this.#d.payments.settings(recipient.accountId)).findByUsername) return fail("INVALID_REQUEST", `no one can be paid as @${name}`, { reason: "not-found" });
      label = `@${recipient.username}`;
    } else {
      via = "email";
      email = input.to.email.trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail("INVALID_REQUEST", "that is not an email address", { field: "email" });
      const found = await this.#personByEmail(email);
      recipient = found && (await this.#d.payments.settings(found.accountId)).findByEmail ? found : undefined;
      // Not on cardafin, or not findable by email: the same answer, so an email's owner is not revealed.
      if (!recipient) return fail("INVALID_REQUEST", "no one on cardafin can be paid at that email", { reason: "not-found" });
      label = email;
    }
    if (recipient?.accountId === payer) return fail("INVALID_REQUEST", "that is you: to move money between your own accounts, use Move", { reason: "self" });

    const payerPerson = this.#d.people ? await this.#d.people.get(payer) : undefined;
    if (recipient) {
      const settings = await this.#d.payments.settings(recipient.accountId);
      if (settings.whoCanPay === "paid-before" && !(await this.#d.payments.hasPaid(recipient.accountId, payer))) {
        return fail("INVALID_REQUEST", "this person only accepts payments from people they have paid", { reason: "not-accepted" });
      }
    }

    if (recipient && !(await this.#canReceive(recipient.accountId))) {
      // By email, the same words as no one at all: an email must never tell a payer who is a member.
      if (via === "email") return fail("INVALID_REQUEST", "no one on cardafin can be paid at that email", { reason: "not-found" });
      return fail("INVALID_REQUEST", `${label} cannot receive yet: they have not added a wallet to cardafin`, { reason: "cannot-receive" });
    }
    if (recipient && (await this.#d.payments.countOpenToRecipient(recipient.accountId)) >= MAX_OPEN_PER_RECIPIENT) {
      return fail("RATE_LIMITED", "too many unfinished payments to this person right now: try again in a few minutes", { reason: "recipient-open" });
    }

    // The payer's side: the account (the one chosen, else the last used, else the main one),
    // its coins (or just the ones picked), its change — and the funds, before any address is handed out.
    const payerSettings = await this.#d.payments.settings(payer);
    const payFrom = input.payFrom ?? (await this.#d.accounts.records(payer)).find((r) => r.rewardAddress === payerSettings.payFromRewardAddress && r.status === "active")?.rewardAddress ?? (await this.#mainAccount(payer))?.rewardAddress;
    if (!payFrom) return fail("INVALID_REQUEST", "add a wallet to pay with", { reason: "no-account-to-pay-with" });
    const spend = await this.#d.accounts.spendable(payer, payFrom, input.changeAddress ? { changeAddress: input.changeAddress } : {});
    if (!spend.ok) return spend;
    if (!spend.value.changeAddress) return fail("INVALID_REQUEST", "cardafin does not know an address of this account for the change yet: your wallet can give one", { reason: "need-change-address" });
    let utxos = spend.value.utxos;
    if (input.coins && input.coins.length > 0) {
      const byRef = new Map(utxos.map((u) => [`${u.txHash}#${u.outputIndex}`, u]));
      const picked = [];
      for (const ref of input.coins) {
        const u = byRef.get(ref);
        if (!u) return fail("INVALID_REQUEST", "a coin you picked is not in this account (or was spent)", { field: "coins", coin: ref });
        picked.push(u);
      }
      utxos = picked;
    }
    const changeAddress = spend.value.changeAddress;
    if (ownTarget && ownTarget.rewardAddress === payFrom) return fail("INVALID_REQUEST", "choose a different account to move it to", { field: "to" });
    const probe = buildTx({ utxos, outputs: [{ address: via === "address" ? label : (ownTarget?.address ?? changeAddress), assets: amounts.value }], changeAddress });
    if (!probe.ok) return probe.error.code === "INSUFFICIENT_FUNDS" && input.coins?.length ? fail("INSUFFICIENT_FUNDS", "the coins you picked do not cover this payment and its fee", { reason: "picked-coins" }) : probe;

    // Only now: where it lands.
    let toAddress = via === "address" ? label : (ownTarget?.address ?? "");
    let oneTime = false;
    let slot: PaymentRecord | undefined;
    const base = {
      ...this.#blank(payer),
      ...(ownTarget ? { kind: "move" as const } : {}),
      payFrom,
      recipientId: ownTarget ? payer : (recipient?.accountId ?? null),
      recipientVia: via,
      recipientLabel: label,
      recipientEmail: email,
      assets: amounts.value,
      note,
      status: "open" as const,
      expiresAt: this.#now() + OPEN_FOR_MS,
    };
    if (recipient) {
      const dest = await this.#destination(recipient.accountId);
      if (!dest) return fail("INVALID_REQUEST", "this person cannot receive right now", { reason: "cannot-receive" });
      if (dest.kind === "one-time") {
        const taken = await this.#takeSlot(recipient.accountId, dest.inbox, base);
        slot = taken.record;
        toAddress = taken.address;
        oneTime = true;
      } else toAddress = dest.address;
    }
    const record = slot ?? (await this.#d.payments.insert(base));
    const built = buildTx({ utxos, outputs: [{ address: toAddress, assets: amounts.value }], changeAddress });
    if (!built.ok) {
      await this.#d.payments.update(record.id, { status: "cancelled" });
      return built;
    }
    await this.#d.payments.update(record.id, { toAddress, bodyHex: bytesToHex(built.value.bodyBytes), fee: built.value.fee });
    const held = lovelaceOf(spend.value.utxos.reduce<Assets>((acc, u) => ({ ...acc, lovelace: (acc[LOVELACE] ?? 0n) + (u.assets[LOVELACE] ?? 0n) }), {}));
    const paying = lovelaceOf(built.value.outputs[0]!.assets);
    const warning =
      !ownTarget && held > 10n * paying && held - paying > 1_000_000_000n
        ? `You are paying from an account holding ${(Number(held) / 1e6).toLocaleString("en-US", { maximumFractionDigits: 2 })} ₳: whoever you pay can see it. Paying from an everyday account keeps your savings private.`
        : null;
    return ok({
      id: record.id,
      status: "open",
      txHex: bytesToHex(encodeTx(built.value.bodyBytes, [])),
      expiresAt: record.expiresAt!,
      summary: {
        to: { label, displayName: recipient?.displayName ?? null, via, oneTime },
        sends: stringify(built.value.outputs[0]!.assets),
        minAdaAdded: built.value.minAdaAdded.toString(),
        fee: built.value.fee.toString(),
        change: stringify(built.value.change.reduce<Assets>((acc, o) => {
          for (const [k, v] of Object.entries(o.assets)) acc[k] = (acc[k] ?? 0n) + v;
          return acc;
        }, {})),
        payFrom: { rewardAddress: payFrom, accountIndex: spend.value.record.accountIndex, lovelace: held.toString() },
        warning,
        assets: await this.#describe(built.value.outputs[0]!.assets),
      },
    });
  }

  // --- a wallet paying by name ----------------------------------------------------------------------
  //
  // The browser wallet builds and signs its own transactions, so it asks only
  // for where a payment to a person lands: made exactly as `quote` makes it
  // (their inbox's next one-time address, else their account's address),
  // recorded as `given`. Every refusal reads the same — unknown, hidden,
  // cannot receive, does not accept from you — so the answer never tells who
  // is on cardafin. Limited per session, and per recipient as quotes are.

  /** How many addresses one session may ask for within PAY_ADDRESS_WINDOW_MS (requests, refused ones included). */
  static readonly PAY_ADDRESS_PER_SESSION = 10;
  static readonly PAY_ADDRESS_WINDOW_MS = 10 * 60 * 1000;
  readonly #asked = new Map<string, number[]>();

  #allowAsk(sessionId: string): boolean {
    const now = this.#now();
    const recent = (this.#asked.get(sessionId) ?? []).filter((t) => t > now - PaymentsService.PAY_ADDRESS_WINDOW_MS);
    if (recent.length >= PaymentsService.PAY_ADDRESS_PER_SESSION) {
      this.#asked.set(sessionId, recent);
      return false;
    }
    recent.push(now);
    this.#asked.set(sessionId, recent);
    if (this.#asked.size > 10_000) {
      for (const [k, v] of this.#asked) if (!v.some((t) => t > now - PaymentsService.PAY_ADDRESS_WINDOW_MS)) this.#asked.delete(k);
    }
    return true;
  }

  async payAddress(session: Session, to: string): Promise<Result<{ display: string; displayName: string | null; address: string; oneTime: boolean; expiresAt: number }>> {
    const payer = session.accountId;
    const typed = to.trim();
    const isEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(typed);
    if (!isEmail && !/^@?[A-Za-z0-9_]{1,40}$/.test(typed)) return fail("INVALID_REQUEST", "to is @username or an email address", { field: "to" });
    if (!this.#allowAsk(session.id)) return fail("RATE_LIMITED", "too many people looked up from this wallet: try again in a few minutes", { reason: "pay-address-rate" });
    const display = isEmail ? typed.toLowerCase() : `@${typed.replace(/^@/, "").toLowerCase()}`;
    const refused = () => fail("INVALID_REQUEST", `${display} cannot be paid through cardafin yet`, { reason: "cannot-pay" });

    let recipient: Person | undefined;
    if (isEmail) {
      const found = await this.#personByEmail(display);
      recipient = found && (await this.#d.payments.settings(found.accountId)).findByEmail ? found : undefined;
    } else {
      const found = this.#d.people ? await this.#d.people.byUsername(display.slice(1)) : undefined;
      recipient = found && (await this.#d.payments.settings(found.accountId)).findByUsername ? found : undefined;
    }
    if (!recipient) return refused();
    if (recipient.accountId === payer) return fail("INVALID_REQUEST", "that is you: pick one of your own accounts instead", { reason: "self" });
    const settings = await this.#d.payments.settings(recipient.accountId);
    if (settings.whoCanPay === "paid-before" && !(await this.#d.payments.hasPaid(recipient.accountId, payer))) return refused();
    const open = (await this.#d.payments.countOpenToRecipient(recipient.accountId)) + (await this.#d.payments.countGivenTo(recipient.accountId, this.#now() - OPEN_FOR_MS));
    if (open >= MAX_OPEN_PER_RECIPIENT) {
      return isEmail ? refused() : fail("RATE_LIMITED", "too many unfinished payments to this person right now: try again in a few minutes", { reason: "recipient-open" });
    }
    const dest = await this.#destination(recipient.accountId);
    if (!dest) return refused();

    const base = {
      ...this.#blank(payer),
      recipientId: recipient.accountId,
      recipientVia: isEmail ? ("email" as const) : ("username" as const),
      recipientLabel: isEmail ? display : `@${recipient.username}`,
      recipientEmail: isEmail ? display : null,
      status: "given" as const,
      expiresAt: this.#now() + OPEN_FOR_MS,
    };
    let address: string;
    let record: PaymentRecord;
    if (dest.kind === "one-time") {
      const taken = await this.#takeSlot(recipient.accountId, dest.inbox, base);
      record = taken.record;
      address = taken.address;
    } else {
      record = await this.#d.payments.insert(base);
      address = dest.address;
    }
    await this.#d.payments.update(record.id, { toAddress: address });
    return ok({ display: base.recipientLabel, displayName: recipient.displayName, address, oneTime: dest.kind === "one-time", expiresAt: record.expiresAt! });
  }

  /**
   * What a wallet shows as news: payments made to you through cardafin and
   * paid since `since` (a cursor from an earlier answer), and money sitting
   * on your one-time inbox addresses, waiting to be moved — the state as it
   * is now, whatever the cursor.
   */
  async notifications(session: Session, since = 0): Promise<{ items: NotificationItem[]; cursor: number; waiting: number }> {
    const me = session.accountId;
    const mine = (await this.#d.payments.forOwner(me)).filter((p) => p.recipientId === me);
    const fromText = async (p: PaymentRecord) => {
      if (p.payerId === me) return null;
      const from = this.#d.people ? await this.#d.people.get(p.payerId) : undefined;
      return from ? `@${from.username}` : "someone";
    };
    const items: NotificationItem[] = [];
    let cursor = since;
    for (const p of mine) {
      if (p.kind !== "payment" || p.status !== "paid" || p.payerId === me || p.paidAt === null || p.paidAt <= since) continue;
      const from = (await fromText(p))!;
      items.push({ id: `received:${p.id}`, kind: "received", at: p.paidAt, from, assets: stringify(p.assets), note: p.note, txHash: p.txHash, text: `${from} sent you ${await this.#amountText(p.assets)}`, href: "/wallets" });
      cursor = Math.max(cursor, p.paidAt);
    }
    const oneTime = mine.filter((p) => p.inboxRewardAddress !== null && p.toAddress !== null && (p.status === "paid" || p.status === "given" || p.status === "shared"));
    const held = oneTime.length ? await this.#d.chain.accounts.getUtxosBatch([...new Set(oneTime.map((p) => p.toAddress!))]) : new Map<string, { assets: Assets }[]>();
    let waiting = 0;
    for (const p of oneTime) {
      const coins = held.get(p.toAddress!) ?? [];
      if (coins.length === 0) continue;
      const assets = coins.reduce<Assets>((acc, u) => {
        for (const [k, v] of Object.entries(u.assets)) acc[k] = (acc[k] ?? 0n) + v;
        return acc;
      }, {});
      const from = await fromText(p);
      waiting += 1;
      items.push({ id: `waiting:${p.id}`, kind: "waiting", at: p.paidAt ?? p.createdAt, from, assets: stringify(assets), note: p.note, txHash: p.txHash, text: `${await this.#amountText(assets)} waiting to be moved from a one-time address`, href: "/wallets" });
    }
    items.sort((a, b) => b.at - a.at);
    return { items, cursor, waiting };
  }

  async #amountText(assets: Assets): Promise<string> {
    const described = await this.#describe(assets);
    const parts = [];
    if (assets[LOVELACE]) parts.push(`${(Number(assets[LOVELACE]) / 1e6).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 6 })} ₳`);
    for (const a of described) {
      const q = assets[a.unit] ?? 0n;
      const shown = a.decimals ? (Number(q) / 10 ** a.decimals).toLocaleString("en-US", { maximumFractionDigits: a.decimals }) : q.toString();
      parts.push(a.kind === "nft" ? a.name : `${shown} ${a.ticker ?? a.name}`);
    }
    return parts.join(" + ") || "a payment";
  }

  /** The payer's wallet signed: put the witnesses on the transaction and submit it. */
  async submit(session: Session, input: { id: string; witnessSetHex: string }): Promise<Result<{ txHash: string }>> {
    await this.#d.payments.expireStale(this.#now());
    const p = await this.#d.payments.get(input.id);
    if (!p || p.payerId !== session.accountId || (p.kind !== "payment" && p.kind !== "move")) return fail("INVALID_REQUEST", "no such payment", { field: "id" });
    if (p.status === "expired") return fail("INVALID_REQUEST", "this payment ran out of time: start it again", { reason: "expired" });
    if (p.status !== "open" || !p.bodyHex) return fail("INVALID_REQUEST", `this payment is ${p.status}`, { reason: p.status });
    if (!this.#d.chain.submitter) return fail("NOT_CONFIGURED", "this server cannot submit transactions to a network yet");
    let witnessBytes: Uint8Array;
    try {
      witnessBytes = hexToBytes(input.witnessSetHex);
    } catch {
      return fail("INVALID_REQUEST", "witnessSetHex must be hex", { field: "witnessSetHex" });
    }
    const witnesses = witnessesFrom(witnessBytes);
    if (!witnesses.ok) return witnesses;
    const submitted = await this.#d.chain.submitter.submitTx(encodeTx(hexToBytes(p.bodyHex), witnesses.value));
    if (!submitted.ok) return submitted;
    await this.#d.payments.update(p.id, { status: "paid", txHash: submitted.value.txHash, paidAt: this.#now() });
    if (p.kind === "payment" && p.payFrom) {
      // The account just paid from is the one offered next time.
      const mine = await this.#d.payments.settings(p.payerId);
      if (mine.payFromRewardAddress !== p.payFrom) await this.#d.payments.saveSettings({ ...mine, payFromRewardAddress: p.payFrom }, this.#now());
    }
    if (p.kind === "payment" && p.recipientId) {
      const to = await this.#emailOf(p.recipientId);
      const from = this.#d.people ? await this.#d.people.get(p.payerId) : undefined;
      if (to && this.#d.mailer) {
        await this.#d.mailer.send({
          to,
          subject: `You received ${await this.#amountText(p.assets)}`,
          text: `${from ? `@${from.username}` : "Someone"} sent you ${await this.#amountText(p.assets)} on cardafin.${p.note ? `\n\nTheir note: “${p.note}”` : ""}\n\nIt is in your inbox account. Open cardafin to see it, or move it to your main account.`,
        }).catch(() => {});
      }
    }
    return ok(submitted.value);
  }

  async cancel(session: Session, id: string): Promise<Result<true>> {
    const p = await this.#d.payments.get(id);
    if (!p || p.payerId !== session.accountId) return fail("INVALID_REQUEST", "no such payment", { field: "id" });
    if (p.status !== "open") return fail("INVALID_REQUEST", `this payment is ${p.status}`);
    await this.#d.payments.update(id, { status: "cancelled" });
    return ok(true);
  }

  async activity(session: Session): Promise<{ items: ActivityItem[]; attemptsToday: number }> {
    const me = session.accountId;
    await this.#d.payments.expireStale(this.#now());
    const items: ActivityItem[] = [];
    for (const p of await this.#d.payments.forOwner(me)) {
      if (p.kind === "receive") continue;
      const sent = p.payerId === me;
      // Someone paying me sees my username; I see theirs. An email payer's email is never shown to me.
      let counterpart: string;
      if (p.kind === "move") counterpart = p.recipientLabel;
      else if (sent) counterpart = p.recipientLabel;
      else {
        const from = this.#d.people ? await this.#d.people.get(p.payerId) : undefined;
        counterpart = from ? `@${from.username}` : "someone";
      }
      // Payments that never went anywhere (and any left waiting from before waiting was removed) are not activity.
      if (p.status === "waiting" || p.status === "finished") continue;
      // An address given to a payer's wallet: cardafin never saw a transaction, so it is not activity
      // (money that arrives on it shows in notifications, as waiting to be moved).
      if (p.status === "given") continue;
      if (!sent && (p.status === "open" || p.status === "expired" || p.status === "cancelled")) continue;
      items.push({
        id: p.id,
        kind: p.kind,
        direction: p.kind === "move" ? "self" : sent ? "sent" : "received",
        status: p.status,
        counterpart,
        assets: stringify(p.assets),
        note: p.note,
        txHash: p.txHash,
        fee: sent && p.fee !== null ? p.fee.toString() : null,
        createdAt: p.createdAt,
        paidAt: p.paidAt,
      });
    }
    return { items, attemptsToday: await this.#d.payments.abandonedTo(me, this.#now() - 24 * 3600 * 1000) };
  }

  // --- moving between one's own accounts -----------------------------------------------------------

  /**
   * Everything in one account to another account of yours: the inbox drain,
   * the tidy-up. At most SWEEP_BATCH coins at a time; `remaining` says how
   * many more moves it takes.
   */
  async move(session: Session, input: { from: string; to: string }): Promise<Result<{ id: string; txHex: string; expiresAt: number; summary: { coins: number; remaining: number; moves: Record<string, string>; fee: string; toAddress: string } }>> {
    const owner = session.accountId;
    await this.#d.payments.expireStale(this.#now());
    if (input.from === input.to) return fail("INVALID_REQUEST", "move to a different account", { field: "to" });
    const from = await this.#d.accounts.spendable(owner, input.from);
    if (!from.ok) return from;
    const to = await this.#d.accounts.spendable(owner, input.to);
    if (!to.ok) return to;
    const settings = await this.#d.payments.settings(owner);
    if (input.to === settings.inboxRewardAddress) return fail("INVALID_REQUEST", "the inbox only receives payments: move money out of it, not into it", { field: "to" });
    const coins = [...from.value.utxos].sort((a, b) => (lovelaceOf(b.assets) > lovelaceOf(a.assets) ? 1 : -1));
    if (coins.length === 0) return fail("INSUFFICIENT_FUNDS", "there is nothing in that account to move");
    const batch = coins.slice(0, SWEEP_BATCH);
    const toAddress = to.value.nextReceive;
    if (!toAddress) return fail("INVALID_REQUEST", "cardafin does not know an address of the account to move to", { reason: "need-wallet-address" });
    const built: Result<BuiltTx> = buildTx({ utxos: batch, outputs: [], changeAddress: toAddress, spendAll: true });
    if (!built.ok) return built;
    const record = await this.#d.payments.insert({
      ...this.#blank(owner),
      kind: "move",
      payFrom: input.from,
      recipientId: owner,
      recipientVia: "self",
      recipientLabel: `Account ${to.value.record.accountIndex ?? "?"}`,
      toAddress,
      assets: built.value.change.reduce<Assets>((acc, o) => {
        for (const [k, v] of Object.entries(o.assets)) acc[k] = (acc[k] ?? 0n) + v;
        return acc;
      }, {}),
      status: "open",
      bodyHex: bytesToHex(built.value.bodyBytes),
      fee: built.value.fee,
      expiresAt: this.#now() + OPEN_FOR_MS,
    });
    return ok({
      id: record.id,
      txHex: bytesToHex(encodeTx(built.value.bodyBytes, [])),
      expiresAt: record.expiresAt!,
      summary: { coins: batch.length, remaining: coins.length - batch.length, moves: stringify(record.assets), fee: built.value.fee.toString(), toAddress },
    });
  }
}
