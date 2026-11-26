// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

import { sqlDatabaseContract } from "../sql/contract.ts";
import { SqliteDatabase } from "./database.ts";

sqlDatabaseContract("sqlite", async () => new SqliteDatabase(":memory:"));
