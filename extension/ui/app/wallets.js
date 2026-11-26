// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Wallets: rename wallets and accounts, remove a wallet, watch a stake address.
// Settings shows the same section (walletsSection).

import { h, toast, errorText } from '../kit.js';
import { confirmsName } from './logic.js';
import { busy, openDialog, panel, passwordField } from './ui.js';

export async function render(ctx) {
  return h('div', { className: 'stack' },
    h('div', { className: 'page-intro' }, h('h2', {}, 'Wallets'), h('p', { className: 'muted' }, 'Every wallet in this browser. Switch from the sidebar.')),
    walletsSection(ctx),
    watchPanel(ctx));
}

export function walletsSection(ctx) {
  const rows = ctx.state.wallets.map((w) => h('div', { className: 'wallet-row' },
    h('div', { className: 'wallet-row-head' },
      h('span', { className: `side-wallet-mark${w.id === ctx.state.active?.walletId ? ' on' : ''}`, 'aria-hidden': 'true' }, (w.name || '?').charAt(0).toUpperCase()),
      h('div', { className: 'grow' }, h('b', {}, w.name), h('small', { className: 'muted block' }, w.kind === 'watch' ? 'Watch-only' : `HD · ${w.accounts.length} ${w.accounts.length === 1 ? 'account' : 'accounts'}`)),
      h('div', { className: 'actions' },
        h('button', { className: 'btn btn-ghost btn-sm', type: 'button', onclick: () => rename(ctx, 'wallet', w) }, 'Rename'),
        h('button', { className: 'btn btn-danger btn-sm', type: 'button', onclick: () => remove(ctx, w) }, 'Remove'))),
    w.kind === 'hd' ? h('ul', { className: 'account-list' }, ...w.accounts.map((a) => h('li', {},
      h('span', {}, a.name, h('small', { className: 'faint' }, ` · #${a.index}`)),
      h('button', { className: 'btn-quiet link', type: 'button', onclick: () => rename(ctx, 'account', w, a), 'aria-label': `Rename ${a.name}` }, 'Rename')))) : null));
  return panel('Wallets', { flush: false, tools: h('a', { className: 'btn btn-ghost btn-sm', href: 'welcome.html', target: '_blank', rel: 'noopener' }, '+ Add a wallet') },
    h('div', { className: 'wallet-rows' }, ...rows));
}

async function rename(ctx, what, wallet, account) {
  const current = what === 'wallet' ? wallet.name : account.name;
  const ok = await openDialog((dialog, close) => {
    const input = h('input', { className: 'input', id: 'rename', value: current, required: true, maxLength: 40 });
    const err = h('p', { className: 'error-text', role: 'alert' });
    const go = h('button', { className: 'btn btn-primary', type: 'submit' }, 'Save');
    const form = h('form', { method: 'dialog' },
      h('h2', {}, what === 'wallet' ? 'Rename wallet' : 'Rename account'),
      h('div', { className: 'field' }, h('label', { htmlFor: 'rename' }, 'Name'), input), err,
      h('div', { className: 'modal-actions' }, h('button', { className: 'btn btn-ghost', type: 'button', onclick: () => close() }, 'Cancel'), go));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = input.value.trim();
      if (!name) { err.textContent = 'Give it a name.'; return; }
      busy(go, true);
      try {
        if (what === 'wallet') await ctx.call('wallets.rename', { walletId: wallet.id, name });
        else await ctx.call('accounts.rename', { walletId: wallet.id, index: account.index, name });
        close(true);
      } catch (x) { err.textContent = errorText(x); busy(go, false); }
    });
    dialog.append(form);
    queueMicrotask(() => input.select());
  });
  if (ok) { toast('Renamed'); ctx.refresh(); }
}

async function remove(ctx, wallet) {
  const ok = await openDialog((dialog, close) => {
    const typed = h('input', { className: 'input', id: 'rm-name', autocomplete: 'off', spellcheck: false });
    const pw = passwordField('rm-pw');
    const err = h('p', { className: 'error-text', role: 'alert' });
    const go = h('button', { className: 'btn btn-danger', type: 'submit', disabled: true }, 'Remove wallet');
    typed.addEventListener('input', () => { go.disabled = !confirmsName(typed.value, wallet.name); });
    const form = h('form', { method: 'dialog' },
      h('h2', {}, `Remove ${wallet.name}`),
      h('p', { className: 'muted' }, wallet.kind === 'watch'
        ? 'It stops showing here. Nothing on chain changes.'
        : 'It is deleted from this browser. Only its recovery phrase can bring it back.'),
      h('div', { className: 'field' }, h('label', { htmlFor: 'rm-name' }, `Type ${wallet.name} to confirm`), typed),
      pw.el, err,
      h('div', { className: 'modal-actions' }, h('button', { className: 'btn btn-ghost', type: 'button', onclick: () => close() }, 'Cancel'), go));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!confirmsName(typed.value, wallet.name)) return;
      busy(go, true);
      try { await ctx.call('wallets.remove', { walletId: wallet.id, password: pw.input.value }); close(true); } catch (x) { err.textContent = errorText(x); busy(go, false); }
    });
    dialog.append(form);
    queueMicrotask(() => typed.focus());
  }, { label: `Remove ${wallet.name}` });
  if (ok) { toast('Wallet removed'); ctx.refresh(); }
}

function watchPanel(ctx) {
  const name = h('input', { className: 'input', id: 'w-name', required: true, maxLength: 40 });
  const stake = h('input', { className: 'input mono-input', id: 'w-stake', required: true, spellcheck: false, placeholder: 'stake…' });
  const err = h('p', { className: 'error-text', role: 'alert' });
  const go = h('button', { className: 'btn btn-ghost btn-md', type: 'submit' }, 'Watch');
  const form = h('form', { className: 'ab-form' },
    h('div', { className: 'field' }, h('label', { htmlFor: 'w-name' }, 'Name'), name),
    h('div', { className: 'field grow' }, h('label', { htmlFor: 'w-stake' }, 'Stake address'), stake),
    go);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.textContent = '';
    if (!/^stake(_test)?1[02-9ac-hj-np-z]{20,}$/.test(stake.value.trim())) { err.textContent = 'That is not a stake address.'; return; }
    busy(go, true);
    try { await ctx.call('wallets.addWatch', { name: name.value.trim(), stakeAddress: stake.value.trim() }); toast('Watching'); ctx.refresh(); } catch (x) { err.textContent = errorText(x); busy(go, false); }
  });
  return panel('Watch a wallet', { flush: false }, h('p', { className: 'muted small' }, 'See balances and activity of a stake address. It cannot sign.'), form, err);
}
