// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The SqlDatabase contract on a real Postgres. `npm run test:postgres`.

import { sqlDatabaseContract } from "../sql/contract.ts";
import { openTestSchema } from "./testing.ts";

sqlDatabaseContract("postgres", openTestSchema);
