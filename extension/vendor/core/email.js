// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George
// generated from src/core/email.ts by scripts/vendor-core.mjs — do not edit

// Email addresses, as far as cardafin needs to understand them: one
// canonical spelling to store and compare, and a sanity check that it could
// receive mail. Nothing cleverer — no Gmail dot-folding, no "+tag"
// stripping: how a provider routes mail is the provider's business.

                                          
import { ok } from "./result.js";
import { fail } from "./errors.js";

export const MAX_EMAIL_LENGTH = 254;

// local@domain.tld: a conservative local part (what people actually use),
// and a domain of dot-separated labels ending in a 2+ letter TLD.
const EMAIL = /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/** Trimmed and lower-cased: "  Ajay@Example.COM " and "ajay@example.com" are one address. */
export function normalizeEmail(input        )         {
  return input.trim().toLowerCase();
}

export function parseEmail(input         )                 {
  if (typeof input !== "string") {
    return fail("INVALID_REQUEST", "email must be a string", { field: "email" });
  }
  const email = normalizeEmail(input);
  const local = email.split("@")[0] ?? "";
  if (email.length > MAX_EMAIL_LENGTH || local.length > 64 || !EMAIL.test(email)) {
    return fail("INVALID_REQUEST", "that does not look like an email address", { field: "email" });
  }
  return ok(email);
}

/** "ajay@example.com" → "aj…@example.com", for showing which address a code went to. */
export function maskEmail(email        )         {
  const [local = "", domain = ""] = email.split("@");
  return `${local.slice(0, 2)}…@${domain}`;
}
