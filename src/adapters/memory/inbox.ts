// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// A Mailer that delivers into memory: the test inbox. Tests read sign-in
// codes from it; the dev console shows it at /inbox, like MailHog would.
// Nothing leaves the process.

import { randomBytes } from "node:crypto";

import type { Mailer, OutgoingEmail } from "../../ports/mailer.ts";

export type InboxMessage = OutgoingEmail & { id: string; at: number };

export class TestInbox implements Mailer {
  readonly #messages: InboxMessage[] = [];
  readonly #capacity: number;
  readonly #now: () => number;

  constructor(opts: { capacity?: number; now?: () => number } = {}) {
    this.#capacity = opts.capacity ?? 200;
    this.#now = opts.now ?? Date.now;
  }

  async send(email: OutgoingEmail): Promise<void> {
    this.#messages.unshift({ ...email, id: randomBytes(6).toString("hex"), at: this.#now() });
    this.#messages.length = Math.min(this.#messages.length, this.#capacity);
  }

  /** Newest first, optionally only those to one address. */
  list(to?: string): InboxMessage[] {
    return this.#messages.filter((m) => to === undefined || m.to === to).map((m) => ({ ...m }));
  }

  /** The newest sign-in code sent to `to`, read from the subject. For tests. */
  latestCode(to: string): string | undefined {
    const subject = this.list(to)[0]?.subject ?? "";
    return /(\d{3}) (\d{3})/.exec(subject)?.slice(1, 3).join("");
  }

  clear(): void {
    this.#messages.length = 0;
  }
}
