// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

import test from "node:test";
import assert from "node:assert/strict";

import { maskEmail, normalizeEmail, parseEmail } from "./email.ts";
import { checkUsername, parseUsername, USERNAME_MIN } from "./username.ts";

test("emails: one canonical spelling, and nothing cleverer", () => {
  assert.equal(normalizeEmail("  Ajay@Example.COM "), "ajay@example.com");
  const kept = parseEmail("first.last+tag@mail.example.co.uk");
  assert.ok(kept.ok);
  assert.equal(kept.value, "first.last+tag@mail.example.co.uk", "dots and +tags are the provider's business");
});

test("emails: what could not receive mail is refused", () => {
  for (const bad of ["", "plain", "a@b", "a@b.c", "two@@example.com", "sp ace@example.com", "a@-example.com", ".a@example.com", "a..b@example.com", `${"x".repeat(65)}@example.com`, 7]) {
    assert.equal(parseEmail(bad).ok, false, String(bad));
  }
});

test("emails: masked for display", () => {
  assert.equal(maskEmail("ajay@example.com"), "aj…@example.com");
});

test("usernames: the rules, each on its own", () => {
  assert.deepEqual(checkUsername("Ajay_George").problems, [], "lower-cased, then fine");
  assert.equal(checkUsername("Ajay_George").username, "ajay_george");
  assert.deepEqual(checkUsername("aj").problems, ["length"], `${USERNAME_MIN} is the minimum`);
  assert.deepEqual(checkUsername("ajy").problems, [], "three characters are enough");
  assert.deepEqual(checkUsername("a".repeat(31)).problems, ["length"]);
  assert.deepEqual(checkUsername("ajay.george").problems, ["characters"]);
  assert.deepEqual(checkUsername("ajay-george").problems, ["characters"]);
  assert.deepEqual(checkUsername("ájaygeorge1").problems, ["characters", "start"]);
  assert.deepEqual(checkUsername("1ajaygeorge").problems, ["start"]);
  assert.deepEqual(checkUsername("admin").problems, ["reserved"], "short reserved names are refused whole");
  assert.deepEqual(checkUsername("admin_ajay").problems, [], "…but only whole");
  assert.deepEqual(checkUsername("_ajaygeorge").problems, ["start"]);
  assert.deepEqual(checkUsername("ajay__george").problems, ["underscores"]);
  assert.deepEqual(checkUsername("ajaygeorge_").problems, ["underscores"]);
  assert.deepEqual(checkUsername("cardafin_ajay").problems, ["reserved"]);
  assert.deepEqual(checkUsername("the_card_a_fin_team").problems, ["reserved"], "underscores do not hide a reserved word");
});

test("usernames: parse gives one readable sentence", () => {
  const r = parseUsername("aj");
  assert.equal(r.ok, false);
  assert.match(r.ok ? "" : r.error.message, /must be 3 to 30 characters/);
  const ok = parseUsername("  Ajay_George1 ");
  assert.ok(ok.ok);
  assert.equal(ok.value, "ajay_george1");
});
