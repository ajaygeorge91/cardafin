// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Staking, read side: what a stake account is delegated to, and the pools
// it could be. And the write side, kept separate because it is not the same
// thing everywhere: on a real chain, changing a delegation is a transaction
// (a certificate) that the wallet signs; the test network applies it
// directly, after the stake key has signed for it.

import type { Network } from "../core/network.ts";
import type { Result } from "../core/result.ts";

export type StakePool = {
  /** bech32 "pool1…": the pool's id on every network. */
  poolId: string;
  ticker: string;
  name: string;
  /** The pool's cut of rewards, 0–100. */
  marginPercent: number;
  fixedCostLovelace: bigint;
  pledgeLovelace: bigint;
  liveStakeLovelace: bigint;
  /** Over 100 means oversaturated: rewards for everyone in it shrink. */
  saturationPercent: number;
  /** The epoch it retires in, if it has announced one. */
  retiringEpoch: number | null;
};

export type StakeAccountState = {
  rewardAddress: string;
  /** A stake key must be registered (a 2 ADA deposit) before it can delegate. */
  registered: boolean;
  poolId: string | null;
  /** Rewards earned and not yet withdrawn. */
  rewardsLovelace: bigint;
  delegatedSinceEpoch: number | null;
};

export interface StakeReader {
  readonly network: Network;
  getStakeAccount(rewardAddress: string): Promise<StakeAccountState>;
  listPools(): Promise<StakePool[]>;
  currentEpoch(): Promise<number>;
}

export interface StakeDelegator {
  /** Delegate to `poolId`, or stop delegating with `null`. Registers the key if needed. */
  delegate(rewardAddress: string, poolId: string | null): Promise<Result<StakeAccountState>>;
}
