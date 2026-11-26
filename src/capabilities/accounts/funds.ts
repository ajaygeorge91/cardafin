// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The `AccountFunds` port, for other modules: what one of a person's
// accounts can spend, where its change goes, and which of its keys a policy
// can be locked to. The composition root hands it to the assets module,
// which mints with it and never learns how wallets are kept.

import type { Network } from "../../core/network.ts";
import { networkId } from "../../core/network.ts";
import type { Result } from "../../core/result.ts";
import { ok } from "../../core/result.ts";
import { paymentKeyHashOf } from "../../core/tx.ts";
import type { AccountFunds, AccountFundsView } from "../../ports/funds.ts";
import type { AccountsDeps } from "./service.ts";
import { AccountsService, addressesFor } from "./service.ts";
import { SqlPaymentStore } from "./payments-store.ts";
import { SqlWalletStore } from "./store.ts";

export class AccountsFunds implements AccountFunds {
  readonly #service: AccountsService;
  readonly #network: Network;

  constructor(deps: Omit<AccountsDeps, "store" | "payments"> & { db: ConstructorParameters<typeof SqlWalletStore>[0] }) {
    const { db, ...rest } = deps;
    this.#service = new AccountsService({ ...rest, store: new SqlWalletStore(db), payments: new SqlPaymentStore(db) });
    this.#network = deps.network;
  }

  async fundsOf(ownerId: string, rewardAddress: string, opts: { changeAddress?: string } = {}): Promise<Result<AccountFundsView>> {
    const spend = await this.#service.spendable(ownerId, rewardAddress, opts);
    if (!spend.ok) return spend;
    const { record, utxos, changeAddress, nextReceive } = spend.value;
    const signingKeyHash = record.accountKeyHex
      ? addressesFor(record.accountKeyHex, record.accountIndex ?? 0, networkId(this.#network)).paymentKeyHash("external", 0)
      : (utxos.map((u) => paymentKeyHashOf(u.address)).find((h) => h !== undefined) ?? null);
    return ok({ utxos, changeAddress, receiveAddress: nextReceive, signingKeyHash });
  }
}
