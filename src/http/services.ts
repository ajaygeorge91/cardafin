// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The composition root for the user-facing modules: one database, one
// mailer, and the stores several modules share — built once, migrated, and
// handed to the router as `services`.
//
// This is the one place that knows which module implements which port:
// identity's verifier and challenge store, sessions' account and session
// stores, profiles' people directory, accounts' funds. Modules themselves only ever see the ports.

import { AccountsFunds } from "../capabilities/accounts/funds.ts";
import { CoseIdentityVerifier } from "../capabilities/identity/verifier.ts";
import { MemoryChallengeStore } from "../capabilities/identity/memory.ts";
import { SqlPeopleDirectory } from "../capabilities/profiles/directory.ts";
import { SqlAccountLinkStore, SqlSessionStore } from "../capabilities/sessions/stores.ts";
import type { CapabilityContext, CapabilityModule, ChainPorts } from "../capabilities/types.ts";
import type { Network } from "../core/network.ts";
import type { SqlDatabase } from "../ports/database.ts";
import type { Mailer } from "../ports/mailer.ts";
import { migrate } from "../services/migrations.ts";
import { systemClock } from "../services/clock.ts";

export type UserServices = Omit<CapabilityContext, "network" | "log" | "clock">;

export async function createUserServices(deps: {
  db: SqlDatabase;
  mailer: Mailer;
  capabilities: readonly CapabilityModule[];
  /** What wallet management reads: the test network in development, a real-network adapter in production. */
  chain?: ChainPorts;
  /** The network the chain is on: needed to derive addresses for paying and minting. */
  network?: Network;
  now?: number;
}): Promise<{ services: UserServices; applied: string[] }> {
  const applied = await migrate(deps.db, deps.capabilities.flatMap((c) => c.migrations ?? []), deps.now);
  const challenges = new MemoryChallengeStore();
  const identity = new CoseIdentityVerifier({ store: challenges });
  const accounts = new SqlAccountLinkStore(deps.db);
  return {
    applied,
    services: {
      db: deps.db,
      mailer: deps.mailer,
      challenges,
      identity,
      accounts,
      sessions: new SqlSessionStore(deps.db),
      people: new SqlPeopleDirectory(deps.db),
      ...(deps.chain ? { chain: deps.chain } : {}),
      ...(deps.chain && deps.network
        ? { funds: new AccountsFunds({ db: deps.db, links: accounts, chain: deps.chain, identity, network: deps.network, clock: systemClock }) }
        : {}),
    },
  };
}
