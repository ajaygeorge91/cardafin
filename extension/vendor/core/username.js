// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George
// generated from src/core/username.ts by scripts/vendor-core.mjs — do not edit

// Usernames: the handle a profile is found by.
//
//   * 3–30 characters;
//   * lower-case letters, digits and underscores; starts with a letter;
//     no double underscore, no trailing underscore;
//   * ASCII only, so look-alike letters from other alphabets cannot
//     impersonate anyone;
//   * compared case-insensitively: input is lower-cased, "Ajay_George"
//     and "ajay_george" are one name;
//   * a short list of names that would mislead is reserved.
//
// 30 bytes also fits a Cardano asset name (32 bytes), should usernames ever
// become tokens.

                                          
import { ok } from "./result.js";
import { fail } from "./errors.js";

export const USERNAME_MIN = 3;
export const USERNAME_MAX = 30;

/** Refused if they appear anywhere in the name (underscores ignored). */
const RESERVED_WORDS = ["cardafin", "administrator", "moderator", "superuser", "helpdesk", "customersupport", "supportteam", "systemadmin"];

/** Refused as the whole name: short words that would mislead on their own. */
const RESERVED_NAMES = ["admin", "root", "api", "www", "help", "support", "mail", "staff", "system", "official", "security", "null", "undefined", "anonymous", "everyone"];

                                                                                             

export function checkUsername(input        )                                                    {
  const username = input.trim().toLowerCase();
  const problems                    = [];
  if (username.length < USERNAME_MIN || username.length > USERNAME_MAX) problems.push("length");
  if (!/^[a-z0-9_]*$/.test(username)) problems.push("characters");
  if (!/^[a-z]/.test(username)) problems.push("start");
  if (/__/.test(username) || /_$/.test(username)) problems.push("underscores");
  const squashed = username.replace(/_/g, "");
  if (RESERVED_WORDS.some((word) => squashed.includes(word)) || RESERVED_NAMES.includes(username)) problems.push("reserved");
  return { username, problems };
}

const MESSAGES                                  = {
  length: `must be ${USERNAME_MIN} to ${USERNAME_MAX} characters`,
  characters: "may use only letters, digits and underscores",
  start: "must start with a letter",
  underscores: "cannot have two underscores in a row or end with one",
  reserved: "is reserved",
};

export function describeUsernameProblems(problems                            )         {
  return `A username ${problems.map((p) => MESSAGES[p]).join(", ")}.`;
}

export function parseUsername(input         )                 {
  if (typeof input !== "string") {
    return fail("INVALID_REQUEST", "username must be a string", { field: "username" });
  }
  const { username, problems } = checkUsername(input);
  return problems.length === 0
    ? ok(username)
    : fail("INVALID_REQUEST", describeUsernameProblems(problems), { field: "username", problems });
}
