// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Preview, preprod and mainnet over Koios REST v1 — public, no key.
//
// Each Koios call is one small function below, named after its endpoint, so
// a change in Koios is a change in one place. Koios is PostgREST: a response
// is at most 1000 rows, and `offset` / `limit` / `order` / column filters go
// in the query string, on POST endpoints too. Amounts arrive as strings and
// leave here as bigints (the core's shapes); a Pool's are strings (the
// message API's shape).

import { assetInfoFrom, CIP68, cip67Of, readCip25, readCip68, referenceUnitOf, splitUnit } from '../assets.js';
import { chunks, errorText, hexBytes, httpClient, networkError, ProviderError } from './http.js';

export const KOIOS_URLS = {
  preview: 'https://preview.koios.rest/api/v1',
  preprod: 'https://preprod.koios.rest/api/v1',
  mainnet: 'https://api.koios.rest/api/v1',
};

const PAGE = 1000;
const MAX_PAGES = 20;

const big = (v) => (v === null || v === undefined || v === '' ? 0n : BigInt(v));

/** A Koios value + asset_list as core Assets. */
export function assetsFromKoios(value, assetList) {
  const assets = { lovelace: big(value) };
  for (const a of assetList ?? []) {
    const unit = String(a.policy_id) + String(a.asset_name ?? '');
    assets[unit] = (assets[unit] ?? 0n) + big(a.quantity);
  }
  return assets;
}

const CERT_TYPES = {
  stake_registration: 'registration',
  stake_deregistration: 'deregistration',
  delegation: 'delegation',
  vote_delegation: 'vote',
};

/** A tx_info row as the provider's TxSummary. */
export function txSummaryFromKoios(t) {
  const io = (x) => ({ address: x.payment_addr?.bech32 ?? x.address ?? null, assets: assetsFromKoios(x.value, x.asset_list) });
  const mint = {};
  for (const m of t.assets_minted ?? []) mint[String(m.policy_id) + String(m.asset_name ?? '')] = big(m.quantity);
  return {
    hash: t.tx_hash,
    at: Number(t.block_time) * 1000,
    block: t.block_height ?? null,
    inputs: (t.inputs ?? []).map(io),
    outputs: (t.outputs ?? []).map(io),
    fee: big(t.fee),
    certs: (t.certificates ?? []).map((c) => ({
      type: CERT_TYPES[c.type] ?? 'other',
      stakeAddress: c.info?.stake_address ?? null,
      poolId: c.info?.pool_id_bech32 ?? c.info?.pool_id ?? null,
      ...(c.type === 'vote_delegation' ? { drep: c.info?.drep_id ?? null } : {}),
      ...(CERT_TYPES[c.type] ? {} : { koiosType: c.type }),
    })),
    withdrawals: (t.withdrawals ?? []).map((w) => ({ rewardAddress: w.stake_addr, amount: big(w.amount) })),
    mint,
  };
}

/** A pool_list / pool_info row as the message API's Pool. */
export function poolFromKoios(row, info) {
  const i = info ?? {};
  const margin = Number(i.margin ?? row.margin ?? 0);
  return {
    id: row.pool_id_bech32,
    ticker: i.meta_json?.ticker ?? row.ticker ?? null,
    name: i.meta_json?.name ?? row.ticker ?? row.pool_id_bech32,
    // Fractions, as the contract's Pool has them: Koios gives saturation in percent, margin as a fraction.
    saturation: i.live_saturation === undefined || i.live_saturation === null ? null : Number(i.live_saturation) / 100,
    margin,
    fixedCost: String(i.fixed_cost ?? row.fixed_cost ?? '0'),
    pledge: String(i.pledge ?? row.pledge ?? '0'),
    liveStake: String(i.live_stake ?? row.active_stake ?? '0'),
    delegators: i.live_delegators === undefined || i.live_delegators === null ? null : Number(i.live_delegators),
    retiringEpoch: i.retiring_epoch ?? row.retiring_epoch ?? null,
    current: false,
  };
}

/** An asset_info row's metadata, folded with what the reference token (CIP-68) says. */
export function assetInfoFromKoios(unit, row, referenceRow) {
  const { policyId, assetNameHex } = splitUnit(unit);
  const cip68Source = (r) => {
    const m = r?.cip68_metadata;
    if (!m || typeof m !== 'object') return null;
    return m[String(CIP68.reference)] ?? m[String(cip67Of(assetNameHex)?.label ?? '')] ?? (Array.isArray(m.fields) ? m : null);
  };
  const cip68 = readCip68(cip68Source(referenceRow) ?? cip68Source(row));
  return assetInfoFrom({
    unit,
    registry: row?.token_registry_metadata ?? null,
    cip25: readCip25(row?.minting_tx_metadata, policyId, assetNameHex),
    cip68,
    supply: row?.total_supply ?? null,
  });
}

export function createKoiosProvider({ network, fetch, base = KOIOS_URLS[network], timeoutMs, retryDelayMs, sleep } = {}) {
  if (!KOIOS_URLS[network] && !base) throw new Error(`no Koios for ${network}`);
  const request = httpClient({ base, fetch, timeoutMs, retryDelayMs, sleep, name: 'Koios' });

  /** Every row of a POST endpoint, page by page. */
  async function paged(path, body, query = '') {
    const out = [];
    for (let page = 0; page < MAX_PAGES; page++) {
      const sep = path.includes('?') || query ? '&' : '?';
      const rows = await request(`${path}${query ? `?${query}` : ''}${sep}offset=${page * PAGE}&limit=${PAGE}`, { method: body ? 'POST' : 'GET', body });
      if (!Array.isArray(rows)) throw networkError('Koios sent an unexpected answer', { path });
      out.push(...rows);
      if (rows.length < PAGE) return out;
    }
    return out;
  }

  // --- one function per endpoint ------------------------------------------------------------

  const koios = {
    tip: async () => (await request('/tip'))[0],
    epochParams: async (epoch) => (await request(`/epoch_params?_epoch_no=${Number(epoch)}`))[0],
    addressUtxos: (addresses) => paged('/address_utxos', { _addresses: addresses, _extended: true }),
    credentialUtxos: (credentials) => paged('/credential_utxos', { _payment_credentials: credentials, _extended: true }),
    accountInfo: (stakeAddresses) => request('/account_info', { method: 'POST', body: { _stake_addresses: stakeAddresses } }),
    accountAddresses: (stakeAddresses) => paged('/account_addresses', { _stake_addresses: stakeAddresses, _empty: true }),
    accountRewards: (stakeAddresses) => paged('/account_rewards', { _stake_addresses: stakeAddresses }),
    addressTxs: (addresses, { beforeSeconds, limit }) =>
      request(`/address_txs?order=block_height.desc&limit=${limit}${beforeSeconds !== undefined ? `&block_time=lt.${beforeSeconds}` : ''}`, { method: 'POST', body: { _addresses: addresses } }),
    txInfo: (hashes) =>
      request('/tx_info', { method: 'POST', body: { _tx_hashes: hashes, _inputs: true, _metadata: false, _assets: true, _withdrawals: true, _certs: true, _scripts: false, _bytecode: false } }),
    assetInfo: (pairs) => request('/asset_info', { method: 'POST', body: { _asset_list: pairs } }),
    poolList: (query) => {
      const q = String(query ?? '').trim();
      const filter = q
        ? /^pool1[0-9a-z]+$/.test(q)
          ? `&pool_id_bech32=eq.${q}`
          : `&ticker=ilike.*${encodeURIComponent(q.replace(/[*,()]/g, ''))}*`
        : '';
      return request(`/pool_list?pool_status=eq.registered&order=active_stake.desc.nullslast&limit=50${filter}`);
    },
    poolInfo: (ids) => request('/pool_info', { method: 'POST', body: { _pool_bech32_ids: ids } }),
    submitTx: (bytes) => request('/submittx', { method: 'POST', body: bytes, headers: { 'content-type': 'application/cbor' }, raw: true }),
  };

  let paramsCache = null;

  return {
    network,
    networkId: network === 'mainnet' ? 1 : 0,
    koios,

    async tip() {
      const t = await koios.tip();
      if (!t) throw networkError('Koios has no tip');
      return { slot: Number(t.abs_slot), epoch: Number(t.epoch_no), time: Number(t.block_time) * 1000, block: Number(t.block_height ?? t.block_no) };
    },

    async params() {
      const { epoch } = await this.tip();
      if (paramsCache?.epoch === epoch) return { ...paramsCache.params };
      const p = await koios.epochParams(epoch);
      if (!p) throw networkError('Koios has no protocol parameters for this epoch');
      const params = {
        minFeeA: Number(p.min_fee_a),
        minFeeB: Number(p.min_fee_b),
        coinsPerUtxoByte: Number(p.coins_per_utxo_size),
        maxTxSize: Number(p.max_tx_size),
        maxValSize: Number(p.max_val_size),
        keyDeposit: Number(p.key_deposit),
        poolDeposit: Number(p.pool_deposit),
      };
      paramsCache = { epoch, params };
      return { ...params };
    },

    async utxos(addresses) {
      const out = [];
      for (const batch of chunks([...new Set(addresses)], 100)) {
        for (const u of await koios.addressUtxos(batch)) {
          out.push({ txHash: u.tx_hash, outputIndex: Number(u.tx_index), address: u.address, assets: assetsFromKoios(u.value, u.asset_list) });
        }
      }
      return out;
    },

    /** UTxOs by payment key hash (hex), for addresses not known one by one. */
    async utxosByCredentials(credentials) {
      const out = [];
      for (const batch of chunks([...new Set(credentials)], 100)) {
        for (const u of await koios.credentialUtxos(batch)) {
          out.push({ txHash: u.tx_hash, outputIndex: Number(u.tx_index), address: u.address, assets: assetsFromKoios(u.value, u.asset_list) });
        }
      }
      return out;
    },

    async accountAddresses(stakeAddress) {
      const rows = await koios.accountAddresses([stakeAddress]);
      return [...new Set(rows.flatMap((r) => r.addresses ?? []))];
    },

    async account(stakeAddress) {
      const [a] = await koios.accountInfo([stakeAddress]);
      if (!a) return { registered: false, poolId: null, rewards: 0n, controlled: 0n, drep: null, deposit: 0n };
      return {
        registered: a.status === 'registered',
        poolId: a.delegated_pool ?? null,
        rewards: big(a.rewards_available),
        controlled: big(a.total_balance),
        drep: a.delegated_drep ?? null,
        deposit: big(a.deposit),
      };
    },

    /** Rewards earned, epoch by epoch (newest last, as Koios sends them). */
    async rewardHistory(stakeAddress) {
      const rows = await koios.accountRewards([stakeAddress]);
      return rows.flatMap((r) => (r.rewards ?? []).map((x) => ({ epoch: Number(x.earned_epoch), spendableEpoch: Number(x.spendable_epoch), amount: big(x.amount), type: x.type, poolId: x.pool_id ?? null })));
    },

    /** Newest first; `before` is a time in ms (the `at` of the oldest one already shown). */
    async txs(addresses, { before, limit = 20 } = {}) {
      const n = Math.max(1, Math.min(Number(limit) || 20, 100));
      const beforeSeconds = before === undefined || before === null ? undefined : Math.floor(Number(before) / 1000);
      const seen = new Map();
      for (const batch of chunks([...new Set(addresses)], 100)) {
        for (const r of await koios.addressTxs(batch, { beforeSeconds, limit: n })) {
          if (!seen.has(r.tx_hash)) seen.set(r.tx_hash, Number(r.block_height));
        }
      }
      const hashes = [...seen].sort((a, b) => b[1] - a[1]).slice(0, n).map(([h]) => h);
      const out = [];
      for (const batch of chunks(hashes, 50)) out.push(...(await koios.txInfo(batch)).map(txSummaryFromKoios));
      return out.sort((a, b) => (b.block ?? 0) - (a.block ?? 0) || b.at - a.at);
    },

    async assets(units) {
      const wanted = [...new Set(units.filter((u) => u !== 'lovelace'))];
      const refs = new Map(wanted.map((u) => [u, referenceUnitOf(u)]).filter(([, r]) => r));
      const all = [...new Set([...wanted, ...refs.values()])];
      const rows = new Map();
      for (const batch of chunks(all, 50)) {
        for (const r of await koios.assetInfo(batch.map((u) => [u.slice(0, 56), u.slice(56)]))) rows.set(String(r.policy_id) + String(r.asset_name ?? ''), r);
      }
      const out = {};
      for (const unit of wanted) out[unit] = assetInfoFromKoios(unit, rows.get(unit), refs.has(unit) ? rows.get(refs.get(unit)) : undefined);
      return out;
    },

    async pools({ query } = {}) {
      const list = await koios.poolList(query);
      const info = new Map();
      for (const batch of chunks(list.map((p) => p.pool_id_bech32), 50)) {
        for (const i of await koios.poolInfo(batch)) info.set(i.pool_id_bech32, i);
      }
      return list.map((p) => poolFromKoios(p, info.get(p.pool_id_bech32)));
    },

    async submit(cborHex) {
      const res = await koios.submitTx(hexBytes(cborHex));
      if (res.ok) {
        const body = (await res.text()).trim();
        const hash = body.replace(/^"|"$/g, '');
        if (!/^[0-9a-f]{64}$/.test(hash)) throw networkError('Koios accepted the transaction but did not say its id');
        return hash;
      }
      const message = await errorText(res);
      if (res.status === 400) throw new ProviderError('INVALID', `the network refused the transaction: ${message}`, { status: 400 });
      throw networkError(`Koios answered ${res.status}: ${message}`, { status: res.status });
    },
  };
}
