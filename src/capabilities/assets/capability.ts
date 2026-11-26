// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// assets: your own tokens and NFTs — minted and burned from your own wallet
// under a policy locked to your key. See README.md.

import type { CapabilityModule } from "../types.ts";
import { ASSETS_MIGRATIONS } from "./migrations.ts";
import { assetsRoutes } from "./routes.ts";

export const assetsCapability: CapabilityModule = {
  name: "assets",
  summary: "Your own tokens and NFTs: minted and burned from your wallet, under a policy locked to your key, with CIP-25 metadata and CIP-14 fingerprints.",
  routes: (ctx) => assetsRoutes(ctx),
  migrations: ASSETS_MIGRATIONS,
};
