// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Staking: the current pool, Withdraw / Stop, and the pools to delegate to.
// Every change: staking.quote -> review (fee, deposit) -> password -> staking.submit -> done.

import { h, formatQuantity, errorText } from '../kit.js';
import { percent, saturationBar, untilText } from './logic.js';
import { ada, busy, doneBody, facts, openDialog, panel, passwordField, searchBox, td } from './ui.js';

export async function render(ctx) {
  const [staking, { pools }] = await Promise.all([ctx.call('staking.get'), ctx.call('staking.pools', {})]);
  const watch = ctx.activeWallet()?.kind === 'watch';
  return h('div', { className: 'stack' },
    h('div', { className: 'page-intro' }, h('h2', {}, 'Staking'), h('p', { className: 'muted' }, `${ctx.accountLabel()}. Your ADA never leaves your wallet.`)),
    current(ctx, staking, watch),
    poolsPanel(ctx, staking, pools, watch));
}

function current(ctx, s, watch) {
  if (!s.pool) {
    return h('section', { className: 'card current' },
      h('div', { className: 'current-pool' }, h('span', { className: 'ticker lg muted-tick' }, '—'),
        h('div', {}, h('b', { className: 'lg' }, 'Not delegated'), h('small', { className: 'muted block' }, s.registered ? 'Your stake key is registered. Pick a pool below.' : 'Pick a pool below. A refundable 2 ADA deposit registers your stake key.'))),
      BigInt(s.rewards ?? '0') > 0n ? facts([['Rewards to withdraw', ada(s.rewards)]], 'facts big') : null,
      !watch && BigInt(s.rewards ?? '0') > 0n ? h('div', { className: 'actions' }, h('button', { className: 'btn btn-primary btn-md', type: 'button', onclick: () => change(ctx, { action: 'withdraw' }) }, 'Withdraw')) : null);
  }
  const hasRewards = BigInt(s.rewards ?? '0') > 0n;
  return h('section', { className: 'card current' },
    h('div', { className: 'current-pool' },
      h('span', { className: 'ticker lg' }, s.pool.ticker || '—'),
      h('div', {}, h('b', { className: 'lg' }, s.pool.name || s.pool.ticker), h('small', { className: 'muted block' }, `Margin ${percent(s.pool.margin)} · ${s.pool.delegators?.toLocaleString('en-US') ?? '—'} delegators`))),
    facts([
      ['Rewards to withdraw', ada(s.rewards ?? '0')],
      s.earned ? ['Earned so far', ada(s.earned)] : null,
      ['Deposit', ada(s.deposit ?? '0')],
      s.nextRewardAt ? ['Next reward', untilText(s.nextRewardAt)] : null,
    ], 'facts big'),
    watch ? null : h('div', { className: 'actions' },
      h('button', { className: 'btn btn-primary btn-md', type: 'button', disabled: !hasRewards, onclick: () => change(ctx, { action: 'withdraw' }) }, 'Withdraw'),
      h('button', { className: 'btn btn-ghost btn-md', type: 'button', onclick: () => change(ctx, { action: 'stop' }) }, 'Stop')));
}

function poolsPanel(ctx, staking, initial, watch) {
  const tbody = h('tbody');
  const draw = (pools) => tbody.replaceChildren(...(pools.length
    ? pools.map((p) => poolRow(ctx, p, staking, watch))
    : [h('tr', {}, h('td', { colSpan: 6, className: 'muted' }, 'No pool matches.'))]));
  draw(initial);
  let timer; let seq = 0;
  const search = searchBox({
    placeholder: 'Ticker or name', label: 'Search pools',
    oninput: (q) => {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        const n = ++seq;
        try { const { pools } = await ctx.call('staking.pools', { query: q.trim() || undefined }); if (n === seq) draw(pools); } catch (e) { if (n === seq) tbody.replaceChildren(h('tr', {}, h('td', { colSpan: 6, className: 'error-text' }, errorText(e)))); }
      }, 250);
    },
  });
  return panel('Pools', { tools: search.el },
    h('div', { className: 'table-box' }, h('table', { className: 'data cards pools' },
      h('thead', {}, h('tr', {}, h('th', {}, 'Pool'), h('th', {}, 'Saturation'), h('th', { className: 'r' }, 'Margin'), h('th', { className: 'r' }, 'Fixed cost'), h('th', { className: 'r' }, 'Delegators'), h('th', { className: 'r' }, h('span', { className: 'sr-only' }, 'Action')))),
      tbody)));
}

function poolRow(ctx, p, staking, watch) {
  const mine = p.current || staking.pool?.id === p.id;
  const sat = saturationBar(p.saturation);
  let action;
  if (mine) action = h('span', { className: 'muted small' }, 'Current');
  else if (sat.over) action = h('span', { className: 'red small' }, 'Oversaturated');
  else if (watch) action = null;
  else action = h('button', { className: 'btn btn-ghost btn-sm', type: 'button', onclick: () => change(ctx, { action: 'delegate', pool: p }) }, 'Delegate');
  return h('tr', { className: mine ? 'mine' : null },
    td('Pool', {}, h('b', { className: 'block' }, p.ticker || '—'), h('small', { className: 'muted block' }, `${p.name || ''}${mine ? ' · yours' : ''}`)),
    td('Saturation', { className: 'nowrap' }, h('span', { className: `bar${sat.over ? ' over' : ''}`, 'aria-hidden': 'true' }, h('i', { style: `width:${sat.width}%` })), h('span', { className: sat.over ? 'red strong' : '' }, `${sat.pct}%`)),
    td('Margin', { className: 'r' }, percent(p.margin)),
    td('Fixed cost', { className: 'r nowrap' }, `${formatQuantity(p.fixedCost ?? '0', 6, { maxFraction: 2 })} ADA`),
    td('Delegators', { className: 'r' }, Number(p.delegators ?? 0).toLocaleString('en-US')),
    td('', { className: 'r' }, action));
}

const COPY = {
  delegate: { title: (p) => `Delegate to ${p?.ticker || 'this pool'}`, go: 'Delegate', done: 'Delegation sent' },
  stop: { title: () => 'Stop staking', go: 'Stop staking', done: 'Staking stopped' },
  withdraw: { title: () => 'Withdraw rewards', go: 'Withdraw', done: 'Rewards withdrawn' },
};

/** quote -> review -> password -> submit -> done, in one dialog. */
async function change(ctx, { action, pool }) {
  const words = COPY[action];
  let quote;
  try {
    quote = await ctx.call('staking.quote', { action, poolId: pool?.id });
  } catch (e) {
    await openDialog((d, close) => d.append(h('div', { className: 'modal-body' }, h('h2', {}, words.title(pool)), h('p', { className: 'error-text' }, errorText(e)),
      h('div', { className: 'modal-actions' }, h('button', { className: 'btn btn-ghost', type: 'button', onclick: () => close() }, 'Close')))));
    return;
  }
  const done = await openDialog((dialog, close) => {
    const deposit = BigInt(quote.deposit ?? '0');
    const pw = passwordField('stake-pw');
    const err = h('p', { className: 'error-text', role: 'alert' });
    const go = h('button', { className: 'btn btn-primary', type: 'submit' }, words.go);
    const form = h('form', { method: 'dialog' },
      h('h2', {}, words.title(pool)),
      action === 'delegate' ? h('p', { className: 'muted' }, `${pool.name}. Your ADA stays in your wallet; rewards arrive every epoch.`) : null,
      action === 'stop' ? h('p', { className: 'muted' }, 'You stop earning rewards. The stake deposit comes back to you.') : null,
      facts([
        ['Network fee', ada(quote.fee)],
        deposit > 0n ? ['Deposit (refundable)', ada(quote.deposit)] : null,
        deposit < 0n ? ['Deposit returned', ada((-deposit).toString())] : null,
      ], 'facts review'),
      pw.el, err,
      h('div', { className: 'modal-actions' }, h('button', { className: 'btn btn-ghost', type: 'button', onclick: () => close() }, 'Cancel'), go));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      err.textContent = '';
      busy(go, true);
      try {
        const { hash } = await ctx.call('staking.submit', { quoteId: quote.quoteId, password: pw.input.value });
        form.replaceWith(doneBody(ctx, words.done, hash, close));
      } catch (x) { err.textContent = errorText(x); busy(go, false); pw.input.select(); }
    });
    dialog.append(form);
    queueMicrotask(() => pw.input.focus());
  }, { label: words.title(pool) });
  if (done) ctx.refresh();
}
