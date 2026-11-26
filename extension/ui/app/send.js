// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Send: to (address, @username or email), one or more assets, review, password, done.
// #/send?unit=<unit>&to=<recipient> prefills.

import { h, formatQuantity, errorText } from '../kit.js';
import { parseAmount, plainAmount, recipientError, routeHash } from './logic.js';
import { ada, amount, assetMark, busy, doneBody, facts, passwordField } from './ui.js';

export async function render(ctx, route) {
  if (ctx.activeWallet()?.kind === 'watch') {
    return h('div', { className: 'stack' }, intro(ctx), h('div', { className: 'notice' }, h('span', {}, 'A watch-only wallet cannot sign. Switch to a wallet with its recovery phrase to send.')));
  }
  const [{ assets, lovelace }, book] = await Promise.all([
    ctx.call('portfolio.get'),
    ctx.call('addressBook.list').catch(() => ({ entries: [] })),
  ]);
  const card = h('section', { className: 'card send' });
  const available = (a) => (a.unit === 'lovelace' ? lovelace?.spendable ?? a.quantity : a.quantity);
  const state = {
    to: route.query.to ?? '',
    rows: [{ unit: assets.some((a) => a.unit === route.query.unit) ? route.query.unit : 'lovelace', text: '' }],
  };
  if (state.rows[0].unit !== 'lovelace' && assets.find((a) => a.unit === state.rows[0].unit)?.isNft) state.rows[0].text = '1';

  const edit = () => {
    const to = h('input', { className: 'input', id: 'send-to', value: state.to, autocomplete: 'off', spellcheck: false, list: 'send-book', placeholder: 'addr… · @username · email', oninput: (e) => { state.to = e.target.value; } });
    const list = h('datalist', { id: 'send-book' }, ...book.entries.map((b) => h('option', { value: b.address }, b.name)));
    const rowsEl = h('div', { className: 'send-rows' });
    const err = h('p', { className: 'error-text', role: 'alert' });

    const drawRows = () => rowsEl.replaceChildren(...state.rows.map((row, i) => {
      const a = assets.find((x) => x.unit === row.unit) ?? assets[0];
      const taken = new Set(state.rows.filter((_, j) => j !== i).map((r) => r.unit));
      const select = h('select', {
        className: 'input', 'aria-label': 'Asset',
        onchange: (e) => { row.unit = e.target.value; row.text = ''; drawRows(); },
      }, ...assets.filter((x) => !taken.has(x.unit)).map((x) => h('option', { value: x.unit, selected: x.unit === row.unit }, x.name || x.ticker)));
      const input = h('input', {
        className: 'input amount', inputMode: 'decimal', autocomplete: 'off', value: row.text, placeholder: '0', 'aria-label': `${a.name} amount`,
        oninput: (e) => { row.text = e.target.value; },
      });
      return h('div', { className: 'send-row' },
        assetMark(a),
        h('div', { className: 'send-asset' }, select, h('small', { className: 'muted' }, `${formatQuantity(available(a), a.decimals)} available`)),
        h('div', { className: 'send-amount' },
          input,
          a.unit !== 'lovelace' ? h('button', { className: 'btn-quiet link small', type: 'button', onclick: () => { row.text = plainAmount(available(a), a.decimals); input.value = row.text; } }, 'Max') : null,
          state.rows.length > 1 ? h('button', { className: 'btn-quiet link small danger', type: 'button', 'aria-label': `Remove ${a.name}`, onclick: () => { state.rows.splice(i, 1); drawRows(); drawAdd(); } }, 'Remove') : null));
    }));
    const addBtn = h('button', { className: 'btn-quiet link add-asset', type: 'button' }, '+ Add an asset');
    const drawAdd = () => { addBtn.hidden = state.rows.length >= assets.length; };
    addBtn.addEventListener('click', () => {
      const next = assets.find((a) => !state.rows.some((r) => r.unit === a.unit));
      if (next) state.rows.push({ unit: next.unit, text: next.isNft ? '1' : '' });
      drawRows(); drawAdd();
    });
    drawRows(); drawAdd();

    const go = h('button', { className: 'btn btn-primary btn-lg', type: 'submit' }, 'Review');
    const form = h('form', { className: 'send-form', novalidate: true },
      h('div', { className: 'field' }, h('label', { htmlFor: 'send-to' }, 'To'), to, list),
      h('div', { className: 'field' }, h('span', { className: 'label' }, 'Assets'), rowsEl, addBtn),
      err,
      h('div', { className: 'form-end' }, go));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      err.textContent = '';
      const problem = recipientError(state.to);
      if (problem) { err.textContent = problem; to.focus(); return; }
      const picked = [];
      for (const row of state.rows) {
        const a = assets.find((x) => x.unit === row.unit);
        const p = parseAmount(row.text, a.decimals);
        if (!p.ok) { err.textContent = `${a.name}: ${p.error}`; return; }
        if (BigInt(p.value) > BigInt(available(a))) { err.textContent = `${a.name}: more than you have.`; return; }
        picked.push({ unit: a.unit, quantity: p.value });
      }
      busy(go, true);
      try {
        const quote = await ctx.call('send.quote', { to: state.to.trim(), assets: picked });
        review(quote);
      } catch (x) { err.textContent = errorText(x); busy(go, false); }
    });
    card.replaceChildren(form);
    queueMicrotask(() => (state.to ? rowsEl.querySelector('input') : to)?.focus());
  };

  const review = (quote) => {
    const pw = passwordField('send-pw');
    const err = h('p', { className: 'error-text', role: 'alert' });
    const go = h('button', { className: 'btn btn-primary btn-lg', type: 'submit' }, 'Send');
    const minAda = BigInt(quote.minAdaAdded ?? '0');
    const form = h('form', { className: 'send-form' },
      h('h3', {}, 'Review'),
      facts([
        ['To', h('span', {}, h('b', {}, quote.to.display),
          quote.to.via === 'cardafin' ? h('small', { className: 'muted block' }, 'A one-time address made for this payment by cardafin') : null,
          quote.to.address && quote.to.address !== quote.to.display ? h('small', { className: 'mono muted block wrap-any' }, quote.to.address) : null)],
        ['Leaving', h('span', { className: 'deltas' }, ...quote.leaving.map((l) => h('span', { className: 'strong num' }, amount(l.quantity, l.decimals, l.name))))],
        minAda > 0n ? ['Held with the tokens', ada(quote.minAdaAdded)] : null,
        BigInt(quote.deposit ?? '0') > 0n ? ['Deposit', ada(quote.deposit)] : null,
        ['Network fee', ada(quote.fee)],
      ], 'facts review'),
      pw.el, err,
      h('div', { className: 'form-end' },
        h('button', { className: 'btn btn-ghost btn-lg', type: 'button', onclick: edit }, 'Back'), go));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      err.textContent = '';
      busy(go, true);
      try {
        const { hash } = await ctx.call('send.submit', { quoteId: quote.quoteId, password: pw.input.value });
        card.replaceChildren(doneBody(ctx, 'Sent', hash, () => { ctx.go('activity'); }));
      } catch (x) {
        err.textContent = errorText(x); busy(go, false); pw.input.select();
      }
    });
    card.replaceChildren(form);
    queueMicrotask(() => pw.input.focus());
  };

  edit();
  return h('div', { className: 'stack' }, intro(ctx), card);
}

const intro = (ctx) => h('div', { className: 'page-intro' }, h('h2', {}, 'Send'), h('p', { className: 'muted' }, `from ${ctx.accountLabel()}`),
  h('a', { className: 'link small', href: routeHash('portfolio') }, 'Back to portfolio'));
