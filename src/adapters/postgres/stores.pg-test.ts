// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Every module store contract, on a real Postgres. `npm run test:postgres`.

import { paymentStoreContract } from "../../capabilities/accounts/payments-store.contract.ts";
import { tokenStoreContract } from "../../capabilities/assets/store.contract.ts";
import { walletStoreContract } from "../../capabilities/accounts/store.contract.ts";
import { profileStoreContract } from "../../capabilities/profiles/store.contract.ts";
import { sessionStoresContract } from "../../capabilities/sessions/store.contract.ts";
import { openTestSchema } from "./testing.ts";

sessionStoresContract("sessions stores on postgres", openTestSchema);
profileStoreContract("profile store on postgres", openTestSchema);
walletStoreContract("wallet store on postgres", openTestSchema);
paymentStoreContract("payment store on postgres", openTestSchema);
tokenStoreContract("token store on postgres", openTestSchema);
