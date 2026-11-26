// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The cardafin dev console's test network (`npm run console`, default
// http://localhost:8787): its dev-only wallet routes under /testnet/api/ and
// its explorer under /v1/explorer/ for pools and asset names. Nothing here
// is real money. Amounts come as strings and leave as bigints (the core's
// shapes); a Pool's are strings (the message API's shape).

import { imageUrl } from '../assets.js';
import { hexBytes, httpClient, networkError, ProviderError } from './http.js';

export const DEFAULT_DEV_SERVER = 'http://localhost:8787';

const big = (v) => (v === null || v === undefined || v === '' ? 0n : BigInt(v));
const assetsOf = (a) => Object.fromEntries(Object.entries(a ?? {}).map(([k, v]) => [k, big(v)]));

export function createDevProvider({ server = DEFAULT_DEV_SERVER, fetch, timeoutMs, retryDelayMs, sleep } = {}) {
  const request = httpClient({ base: server, fetch, timeoutMs, retryDelayMs, sleep, name: 'the dev console' });

  return {
    network: 'dev',
    networkId: 0,
    server,

    async tip() {
      const t = await request('/testnet/api/tip');
      return { slot: t.slot, epoch: t.epoch, time: t.time, block: t.block };
    },

    async params() {
      return await request('/testnet/api/params');
    },

    async utxos(addresses) {
      if (addresses.length === 0) return [];
      const { utxos } = await request('/testnet/api/utxos', { method: 'POST', body: { addresses: [...new Set(addresses)] } });
      return utxos.map((u) => ({ txHash: u.txHash, outputIndex: u.outputIndex, address: u.address, assets: assetsOf(u.assets) }));
    },

    async accountAddresses(stakeAddress) {
      return (await this.account(stakeAddress)).addresses;
    },

    async account(stakeAddress) {
      const a = await request(`/testnet/api/account?stake=${encodeURIComponent(stakeAddress)}`);
      return {
        registered: a.registered,
        poolId: a.poolId ?? null,
        rewards: big(a.rewards),
        controlled: big(a.controlled),
        drep: a.drep ?? null,
        deposit: a.registered ? 2_000_000n : 0n,
        addresses: a.addresses ?? [],
      };
    },

    async txs(addresses, { before, limit = 20 } = {}) {
      const { txs } = await request('/testnet/api/txs', { method: 'POST', body: { addresses, limit, ...(before !== undefined && before !== null ? { before } : {}) } });
      return txs.map((t) => ({
        hash: t.hash,
        at: t.at,
        block: t.block,
        inputs: t.inputs.map((x) => ({ address: x.address, assets: assetsOf(x.assets) })),
        outputs: t.outputs.map((x) => ({ address: x.address, assets: assetsOf(x.assets) })),
        fee: big(t.fee),
        certs: t.certs.map((c) => ({ type: c.type, stakeAddress: c.rewardAddress, poolId: c.poolId ?? null })),
        withdrawals: t.withdrawals.map((w) => ({ rewardAddress: w.rewardAddress, amount: big(w.amount) })),
        mint: assetsOf(t.mint),
      }));
    },

    async assets(units) {
      const { assets } = await request('/v1/explorer/assets');
      const byUnit = new Map(assets.map((a) => [a.unit, a]));
      const out = {};
      for (const unit of units) {
        if (unit === 'lovelace') continue;
        const a = byUnit.get(unit);
        if (!a) continue;
        out[unit] = { name: a.name, ticker: a.ticker ?? null, decimals: a.decimals ?? 0, image: imageUrl(a.image), isNft: a.kind === 'nft', description: a.description ?? null };
      }
      return out;
    },

    async pools({ query } = {}) {
      const { pools } = await request('/v1/explorer/pools');
      const q = String(query ?? '').trim().toLowerCase();
      return pools
        .filter((p) => !q || p.poolId === q || p.ticker.toLowerCase().includes(q) || p.name.toLowerCase().includes(q))
        .map((p) => ({
          id: p.poolId,
          ticker: p.ticker,
          name: p.name,
          // Fractions, as the contract's Pool has them (0.58 is 58%).
          saturation: p.saturationPercent === null || p.saturationPercent === undefined ? null : p.saturationPercent / 100,
          margin: p.marginPercent / 100,
          fixedCost: String(p.fixedCostLovelace),
          pledge: String(p.pledgeLovelace),
          liveStake: String(p.liveStakeLovelace),
          delegators: Array.isArray(p.delegators) ? p.delegators.length : null,
          retiringEpoch: p.retiringEpoch ?? null,
          current: false,
        }));
    },

    async submit(cborHex) {
      hexBytes(cborHex);
      const res = await request('/testnet/api/submit', { method: 'POST', body: { cbor: cborHex }, raw: true });
      let body;
      try {
        body = await res.json();
      } catch {
        throw networkError(`the dev console answered ${res.status}`);
      }
      if (res.ok && typeof body?.hash === 'string') return body.hash;
      const message = body?.error?.message ?? `the dev console answered ${res.status}`;
      if (res.status === 400) throw new ProviderError('INVALID', message, body?.error?.details);
      throw networkError(message, { status: res.status });
    },
  };
}
