// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Paying from one of a person's accounts, for a module other than the one
// that knows their wallets: the coins it can spend, where change goes, and
// a key of the account that can sign. The accounts module implements it;
// the assets module mints with it.

import type { Result } from "../core/result.ts";
import type { Utxo } from "../core/types.ts";

export type AccountFundsView = {
  /** Every coin of the account, found through its key (or its stake key). */
  utxos: Utxo[];
  /** Where change goes: the account's next unused change address, or an address its wallet gave. */
  changeAddress: string | null;
  /** Where to send things to the account itself: its next unused receive address, if known. */
  receiveAddress: string | null;
  /**
   * A payment key hash of the account the person's wallet can sign with — the
   * key at m/1852'/1815'/a'/0/0 when the account key is known, else the key of
   * an address it already uses. What a policy for this account is locked to.
   */
  signingKeyHash: string | null;
};

export interface AccountFunds {
  /**
   * The funds of one of `ownerId`'s accounts. Refused if it is not theirs.
   * `changeAddress` is an address the wallet gave, used when cardafin cannot
   * work one out (an account with no key).
   */
  fundsOf(ownerId: string, rewardAddress: string, opts?: { changeAddress?: string }): Promise<Result<AccountFundsView>>;
}
