// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The profile as its owner sees it. Accounts come from a small in-memory
// AccountLinkStore: this module never imports sessions.

import test from "node:test";
import assert from "node:assert/strict";

import { SqliteDatabase } from "../../adapters/sqlite/database.ts";
import { ok } from "../../core/result.ts";
import type { AccountLinkStore, LinkedAccount, Session } from "../../ports/sessions.ts";
import { migrate } from "../../services/migrations.ts";
import { PROFILES_MIGRATIONS } from "./migrations.ts";
import { ProfileService } from "./service.ts";
import { SqlProfileStore } from "./store.ts";

const ACCOUNT: LinkedAccount = {
  accountId: "acct_1",
  createdAt: 100,
  credentials: [
    { ref: { kind: "email", email: "ajay@example.com" }, linkedAt: 100, lastUsedAt: 300 },
    { ref: { kind: "wallet", rewardAddress: "stake_test1uqexample" }, linkedAt: 200, label: "Lace", publicKeyHex: "ab".repeat(32) },
  ],
};

const SESSION: Session = { id: "s1", accountId: "acct_1", client: "web", credential: { kind: "email", email: "ajay@example.com" }, issuedAt: 300, expiresAt: 999 };

function accounts(known: LinkedAccount[]): AccountLinkStore {
  const byId = new Map(known.map((a) => [a.accountId, a]));
  return {
    get: async (id) => byId.get(id),
    findByCredential: async () => undefined,
    create: async () => ok(ACCOUNT),
    link: async () => ok(ACCOUNT),
    unlink: async () => ok(ACCOUNT),
    touch: async () => {},
  };
}

async function setup(known = [ACCOUNT]) {
  const db = new SqliteDatabase(":memory:");
  await migrate(db, PROFILES_MIGRATIONS);
  return new ProfileService({ profiles: new SqlProfileStore(db), accounts: accounts(known), clock: { now: () => 500 } });
}

test("a new profile needs a username, and shows its emails and wallets", async () => {
  const profiles = await setup();
  const me = await profiles.me(SESSION);
  assert.equal(me.username, null);
  assert.equal(me.needs, "username");
  assert.deepEqual(me.emails, [{ email: "ajay@example.com", linkedAt: 100, lastUsedAt: 300 }]);
  assert.deepEqual(me.wallets, [{ rewardAddress: "stake_test1uqexample", label: "Lace", publicKeyHex: "ab".repeat(32), linkedAt: 200, lastUsedAt: null }]);
  assert.deepEqual(me.session.signedInWith, { kind: "email", value: "ajay@example.com" });
});

test("choosing a username: checked, claimed, and then the profile needs nothing", async () => {
  const profiles = await setup();
  assert.deepEqual(await profiles.check("Ajay_George"), { username: "ajay_george", available: true, problems: [], message: null });
  const claimed = await profiles.claimUsername(SESSION, "Ajay_George");
  assert.ok(claimed.ok);
  assert.equal(claimed.value.username, "ajay_george");
  assert.equal(claimed.value.needs, null);
  assert.deepEqual(await profiles.check("ajay_george"), { username: "ajay_george", available: false, problems: [], message: "That username is taken." });
});

test("a username that breaks the rules is explained, not just refused", async () => {
  const profiles = await setup();
  const short = await profiles.check("aj");
  assert.equal(short.available, false);
  assert.deepEqual(short.problems, ["length"]);
  assert.match(short.message ?? "", /3 to 30 characters/);
  const claim = await profiles.claimUsername(SESSION, "ajay george!");
  assert.equal(claim.ok ? "" : claim.error.code, "INVALID_REQUEST");
});

test("display name: trimmed, limited, clearable", async () => {
  const profiles = await setup();
  const set = await profiles.setDisplayName(SESSION, "  Ajay   George ");
  assert.ok(set.ok);
  assert.equal(set.value.displayName, "Ajay George");
  assert.equal((await profiles.setDisplayName(SESSION, "x".repeat(51))).ok, false);
  assert.equal((await profiles.setDisplayName(SESSION, "bad\u0000name")).ok, false);
  assert.equal((await profiles.setDisplayName(SESSION, 7)).ok, false);
  const cleared = await profiles.setDisplayName(SESSION, "");
  assert.ok(cleared.ok);
  assert.equal(cleared.value.displayName, null);
});

test("a session whose account is gone is told to sign in again", async () => {
  const profiles = await setup([]);
  await assert.rejects(profiles.me(SESSION), (e: { code?: string }) => e.code === "NOT_SIGNED_IN");
});

test("the public side of a profile: username, display name, since when — never emails or wallets", async () => {
  const profiles = await setup();
  assert.ok((await profiles.claimUsername(SESSION, "ajay_g")).ok);
  await profiles.setDisplayName(SESSION, "Ajay G");
  const seen = await profiles.publicProfile("@AJAY_G");
  assert.deepEqual(seen, { username: "ajay_g", displayName: "Ajay G", memberSince: 500 });
  assert.equal(JSON.stringify(seen).includes("example.com"), false);
  assert.equal(await profiles.publicProfile("nobody_here"), undefined);
  assert.equal(await profiles.publicProfile("not a name!"), undefined);
});

test("changing a username: only once one is chosen; taken names refused; the old one is free again", async () => {
  const profiles = await setup([ACCOUNT, { ...ACCOUNT, accountId: "acct_2" }]);
  const early = await profiles.changeUsername(SESSION, "new_name");
  assert.equal(early.ok ? "" : (early.error.details as { reason: string }).reason, "no-username");
  assert.ok((await profiles.claimUsername(SESSION, "first_name")).ok);
  assert.ok((await profiles.claimUsername({ ...SESSION, accountId: "acct_2" }, "taken_name")).ok);
  const taken = await profiles.changeUsername(SESSION, "Taken_Name");
  assert.equal(taken.ok ? "" : taken.error.code, "CONFLICT");
  const same = await profiles.changeUsername(SESSION, "first_name");
  assert.ok(same.ok, "your own name is not taken");
  const changed = await profiles.changeUsername(SESSION, "second_name");
  assert.ok(changed.ok);
  assert.equal(changed.value.username, "second_name");
  assert.equal((await profiles.check("first_name")).available, true);
  const bad = await profiles.changeUsername(SESSION, "x");
  assert.equal(bad.ok ? "" : bad.error.code, "INVALID_REQUEST");
});
