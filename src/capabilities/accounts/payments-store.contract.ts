// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The payments store as a contract: SQLite (payments-store.test.ts) and
// Postgres (src/adapters/postgres/stores.pg-test.ts). The one promise that
// matters most: an inbox slot is handed out once, ever — even to two payers
// at the same instant.

import test from "node:test";
import assert from "node:assert/strict";

import type { SqlDatabase } from "../../ports/database.ts";
import { migrate } from "../../services/migrations.ts";
import { ACCOUNTS_MIGRATIONS } from "./migrations.ts";
import type { PaymentRecord } from "./payments-store.ts";
import { DEFAULT_SETTINGS, SqlPaymentStore } from "./payments-store.ts";

export function paymentStoreContract(label: string, open: () => Promise<SqlDatabase>): void {
  const it = (name: string, fn: (store: SqlPaymentStore) => Promise<void>) =>
    test(`${label}: ${name}`, async () => {
      const db = await open();
      try {
        await migrate(db, ACCOUNTS_MIGRATIONS);
        await fn(new SqlPaymentStore(db));
      } finally {
        await db.close();
      }
    });

  const payment = (store: SqlPaymentStore, over: Partial<PaymentRecord> = {}): Omit<PaymentRecord, "inboxIndex"> => ({
    id: store.newId(),
    kind: "payment",
    payerId: "acct_payer",
    payFrom: null,
    recipientId: "acct_alice",
    recipientVia: "username",
    recipientLabel: "@alice",
    recipientEmail: null,
    toAddress: null,
    inboxRewardAddress: "stake_test1inbox",
    assets: { lovelace: 45_000_000_000_000_000n },
    note: null,
    status: "open",
    bodyHex: null,
    fee: null,
    txHash: null,
    createdAt: 1,
    expiresAt: 100,
    paidAt: null,
    ...over,
  });

  it("settings start private and findable, and are saved per profile", async (store) => {
    assert.deepEqual(await store.settings("acct_alice"), DEFAULT_SETTINGS("acct_alice"));
    await store.saveSettings({ ...DEFAULT_SETTINGS("acct_alice"), findByEmail: false, whoCanPay: "paid-before", inboxRewardAddress: "stake_test1x" }, 1);
    const s = await store.settings("acct_alice");
    assert.deepEqual([s.findByEmail, s.findByUsername, s.whoCanPay, s.inboxRewardAddress], [false, true, "paid-before", "stake_test1x"]);
    assert.deepEqual(await store.settings("acct_bob"), DEFAULT_SETTINGS("acct_bob"));
  });

  it("inbox slots: 0, 1, 2 … per inbox account, never reused; none without an inbox; amounts beyond 2^53 kept exactly", async (store) => {
    const a = await store.insert(payment(store));
    const b = await store.insert(payment(store));
    const other = await store.insert(payment(store, { inboxRewardAddress: "stake_test1other" }));
    const none = await store.insert(payment(store, { inboxRewardAddress: null }));
    assert.deepEqual([a.inboxIndex, b.inboxIndex, other.inboxIndex, none.inboxIndex], [0, 1, 0, null]);
    await store.update(a.id, { status: "cancelled" });
    assert.equal((await store.insert(payment(store))).inboxIndex, 2);
    assert.deepEqual(await store.allocated("stake_test1inbox"), [0, 1, 2]);
    assert.equal((await store.get(a.id))?.assets["lovelace"], 45_000_000_000_000_000n);
  });

  it("two payers at the same instant get two slots", async (store) => {
    const got = await Promise.all(Array.from({ length: 6 }, () => store.insert(payment(store))));
    assert.deepEqual(got.map((p) => p.inboxIndex).sort((x, y) => x! - y!), [0, 1, 2, 3, 4, 5]);
  });

  it("stale open payments expire; counts, attempts and paid-before look where they should", async (store) => {
    const open = await store.insert(payment(store, { expiresAt: 50 }));
    await store.insert(payment(store, { expiresAt: 500 }));
    assert.equal(await store.countOpenByPayer("acct_payer"), 2);
    assert.equal(await store.expireStale(100), 1);
    assert.equal((await store.get(open.id))?.status, "expired");
    assert.equal(await store.countOpenToRecipient("acct_alice"), 1);
    assert.equal(await store.abandonedTo("acct_alice", 0), 1);
    const paid = await store.insert(payment(store, { payerId: "acct_alice", recipientId: "acct_payer", status: "paid", inboxRewardAddress: null }));
    assert.ok(await store.hasPaid("acct_alice", "acct_payer"));
    assert.equal(await store.hasPaid("acct_payer", "acct_alice"), false);
    await store.update(paid.id, { txHash: "ab".repeat(32), fee: 170_000n, paidAt: 9 });
    assert.deepEqual([(await store.get(paid.id))?.fee, (await store.get(paid.id))?.paidAt], [170_000n, 9]);
    assert.equal((await store.forOwner("acct_alice")).length, 3, "two to her, one from her");
  });
}
