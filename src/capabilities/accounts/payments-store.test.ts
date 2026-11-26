// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

import { SqliteDatabase } from "../../adapters/sqlite/database.ts";
import { paymentStoreContract } from "./payments-store.contract.ts";

paymentStoreContract("payment store on sqlite", async () => new SqliteDatabase(":memory:"));
