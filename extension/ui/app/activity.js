// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Activity: every transaction of the active account, newest first, paged with `next`.

import { h, shorten } from '../kit.js';
import { KIND_NAMES, activityTitle, explorerTxUrl, whenText } from './logic.js';
import { ada, amount, busy, empty, panel, td } from './ui.js';

export async function render(ctx) {
  const first = await ctx.call('activity.list', {});
  const { network, settings } = ctx.state;
  const tbody = h('tbody');
  const more = h('button', { className: 'btn btn-ghost btn-sm', type: 'button' }, 'Load more');
  const foot = h('div', { className: 'feed-foot' }, more);
  let next = first.next;

  const add = (items) => tbody.append(...items.map((item) => row(item, network, settings?.devServer)));
  add(first.items);
  foot.hidden = !next;
  more.addEventListener('click', async () => {
    busy(more, true);
    try {
      const page = await ctx.call('activity.list', { before: next });
      add(page.items);
      next = page.next;
      foot.hidden = !next;
    } finally { busy(more, false); }
  });

  if (!first.items.length) return h('div', { className: 'stack' }, pageTitle(ctx), panel('Transactions', { flush: false }, empty('No transactions yet. Receive some ADA to get started.')));

  return h('div', { className: 'stack' }, pageTitle(ctx),
    panel('Transactions', {},
      h('div', { className: 'table-box' }, h('table', { className: 'data cards activity' },
        h('thead', {}, h('tr', {}, h('th', {}, 'When'), h('th', {}, 'What'), h('th', { className: 'r' }, 'Amounts'), h('th', { className: 'r' }, 'Fee'), h('th', {}, 'Transaction'))),
        tbody)),
      foot));
}

const pageTitle = (ctx) => h('div', { className: 'page-intro' }, h('h2', {}, 'Activity'), h('p', { className: 'muted' }, ctx.accountLabel()));

function row(item, network, devServer) {
  const url = explorerTxUrl(network, item.hash, devServer);
  return h('tr', {},
    td('When', { className: 'nowrap muted' }, whenText(item.at)),
    td('What', {}, h('div', {}, h('b', {}, activityTitle(item)), h('small', { className: 'muted block' }, KIND_NAMES[item.kind] ?? item.kind))),
    td('Amounts', { className: 'r' }, h('div', { className: 'deltas' }, ...item.deltas.map((d) => h('span', {
      className: `num nowrap strong${BigInt(d.quantity) > 0n ? ' plus' : ''}`,
    }, amount(d.quantity, d.decimals, d.name, { signed: true }))))),
    td('Fee', { className: 'r muted nowrap' }, item.fee && item.fee !== '0' ? ada(item.fee) : '—'),
    td('Transaction', { className: 'mono small' }, url
      ? h('a', { className: 'link', href: url, target: '_blank', rel: 'noopener', title: item.hash }, shorten(item.hash, 8, 6))
      : shorten(item.hash, 8, 6)));
}
