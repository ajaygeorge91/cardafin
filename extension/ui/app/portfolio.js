// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Portfolio: every asset as an equal row, a staking summary, recent activity.

import { h, formatQuantity } from '../kit.js';
import { activityTitle, filterAssets, headlineDelta, routeHash, shortPolicy, untilText, whenText } from './logic.js';
import { ada, amount, assetMark, empty, failed, panel, searchBox, td } from './ui.js';

export async function render(ctx) {
  const [portfolio, staking, activity] = await Promise.allSettled([
    ctx.call('portfolio.get'), ctx.call('staking.get'), ctx.call('activity.list', {}),
  ]);
  if (portfolio.status === 'rejected') throw portfolio.reason;
  return h('div', { className: 'split' },
    assetsPanel(ctx, portfolio.value),
    h('div', { className: 'split-side' },
      staking.status === 'fulfilled' ? stakingCard(staking.value) : panel('Staking', {}, h('div', { className: 'pad' }, failed(staking.reason))),
      activity.status === 'fulfilled' ? activityCard(activity.value.items) : panel('Activity', {}, h('div', { className: 'pad' }, failed(activity.reason)))));
}

function assetsPanel(ctx, { assets, lovelace }) {
  const watch = ctx.activeWallet()?.kind === 'watch';
  const tokens = assets.filter((a) => !a.isNft);
  const nfts = assets.filter((a) => a.isNft);
  const tbody = h('tbody');
  const draw = (q) => {
    const rows = filterAssets(tokens, q).map((a) => assetRow(a, lovelace, watch));
    const nftHit = filterAssets(nfts, q);
    if (nftHit.length) rows.push(nftRow(nftHit));
    tbody.replaceChildren(...(rows.length ? rows : [h('tr', {}, h('td', { colSpan: 4, className: 'muted' }, q ? 'Nothing matches.' : 'No assets yet.'))]));
  };
  draw('');
  const search = searchBox({ placeholder: 'Filter', label: 'Filter assets', oninput: draw });
  return panel('Assets', { tools: search.el },
    h('div', { className: 'table-box' }, h('table', { className: 'data cards assets' },
      h('thead', {}, h('tr', {}, h('th', {}, 'Asset'), h('th', { className: 'r' }, 'Amount'), h('th', { className: 'hide-sm' }, 'Policy'), h('th', { className: 'r' }, h('span', { className: 'sr-only' }, 'Actions')))),
      tbody)));
}

function assetRow(a, lovelace, watch) {
  const isAda = a.unit === 'lovelace';
  const sub = isAda
    ? `${formatQuantity(lovelace?.spendable ?? a.quantity, 6)} spendable`
    : a.ticker && a.ticker !== a.name ? a.ticker : 'Token';
  return h('tr', {},
    td('Asset', {}, h('div', { className: 'asset' }, assetMark(a), h('div', {}, h('b', {}, a.name || a.ticker || shortPolicy(a.policyId)), h('small', {}, sub)))),
    td('Amount', { className: 'r strong' }, formatQuantity(a.quantity, a.decimals)),
    td('Policy', { className: 'hide-sm mono faint small', title: a.policyId || null }, isAda ? '—' : shortPolicy(a.policyId)),
    td('', { className: 'r' }, watch ? null : h('a', { className: 'link', href: routeHash('send', null, { unit: a.unit }), 'aria-label': `Send ${a.name}` }, 'Send')));
}

function nftRow(nfts) {
  const policies = new Set(nfts.map((n) => n.policyId)).size;
  return h('tr', {},
    td('Asset', {}, h('div', { className: 'asset' }, h('span', { className: 'asset-mark nft', 'aria-hidden': 'true' }, 'N'),
      h('div', {}, h('b', {}, 'NFTs'), h('small', {}, `${nfts.length} ${nfts.length === 1 ? 'item' : 'items'}`)))),
    td('Amount', { className: 'r strong' }, String(nfts.length)),
    td('Policy', { className: 'hide-sm faint small' }, `${policies} ${policies === 1 ? 'policy' : 'policies'}`),
    td('', { className: 'r' }, h('a', { className: 'link', href: routeHash('nfts') }, 'View')));
}

function stakingCard(s) {
  const body = h('div', { className: 'pad stack-sm' });
  if (s.pool) {
    body.append(...[
      h('div', { className: 'pool-line' }, h('span', { className: 'ticker' }, s.pool.ticker || '—'), h('b', {}, s.pool.name || shortPolicy(s.pool.id))),
      line('Rewards to withdraw', ada(s.rewards ?? '0')),
      s.nextRewardAt ? line('Next reward', untilText(s.nextRewardAt)) : null,
    ].filter(Boolean)); // append() would print a null as "null"
  } else {
    body.append(h('p', { className: 'muted' }, s.registered ? 'Registered, not delegated to a pool.' : 'Not staking. Your ADA can earn rewards and stays in your wallet.'));
  }
  body.append(h('a', { className: 'link', href: routeHash('staking') }, s.pool ? 'Manage staking' : 'Choose a pool'));
  return panel('Staking', { flush: false }, body);
}

const line = (k, v) => h('div', { className: 'kv' }, h('span', { className: 'muted' }, k), h('span', { className: 'num strong' }, v));

function activityCard(items) {
  const list = items.slice(0, 4).map((item) => {
    const d = headlineDelta(item.deltas);
    return h('div', { className: 'feed-row' },
      h('div', {}, h('b', {}, activityTitle(item)), h('small', {}, whenText(item.at))),
      d ? h('span', { className: `strong num nowrap${BigInt(d.quantity) > 0n ? ' plus' : ''}` }, amount(d.quantity, d.decimals, d.name, { signed: true })) : null);
  });
  return panel('Activity', {},
    ...(list.length ? list : [h('div', { className: 'pad' }, empty('Nothing yet.'))]),
    h('div', { className: 'feed-foot' }, h('a', { className: 'link', href: routeHash('activity') }, 'All activity')));
}
