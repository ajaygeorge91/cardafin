// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// accounts: wallet management — wallets and their stake accounts, every
// address by derivation path, gap-limit discovery, delegation, portfolio.
// See README.md.

import type { CapabilityModule } from "../types.ts";
import { ACCOUNTS_MIGRATIONS } from "./migrations.ts";
import { accountsRoutes } from "./routes.ts";

export const accountsCapability: CapabilityModule = {
  name: "accounts",
  summary: "Wallet management: stake accounts, addresses by derivation path, gap-limit discovery, delegation and portfolio.",
  routes: (ctx) => accountsRoutes(ctx),
  migrations: ACCOUNTS_MIGRATIONS,
};
