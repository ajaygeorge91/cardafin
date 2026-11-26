// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

import { SqliteDatabase } from "../../adapters/sqlite/database.ts";
import { sessionStoresContract } from "./store.contract.ts";

sessionStoresContract("sessions stores on sqlite", async () => new SqliteDatabase(":memory:"));
