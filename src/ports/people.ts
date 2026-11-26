// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Finding a person to pay: by username (their public handle) or by an
// exact email. The profiles module keeps usernames; sessions keeps emails.
// Whoever pays never learns more than the username and the name a person
// chose to show.

export type Person = {
  accountId: string;
  username: string;
  displayName: string | null;
};

export interface PeopleDirectory {
  get(accountId: string): Promise<Person | undefined>;
  byUsername(username: string): Promise<Person | undefined>;
  /** Usernames starting with `prefix` (lowercase), shortest first, at most `limit`. */
  searchUsernames(prefix: string, limit: number): Promise<Person[]>;
}
