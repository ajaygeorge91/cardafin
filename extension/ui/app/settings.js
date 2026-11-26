// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Settings: network (mainnet gated), auto-lock, password, recovery phrase, the
// cardafin link, wallets.

import { h, toast, errorText } from '../kit.js';
import { MAINNET_PHRASE, NETWORK_NAMES, confirmsMainnet } from './logic.js';
import { busy, passwordField } from './ui.js';
import { walletsSection } from './wallets.js';

export async function render(ctx) {
  return h('div', { className: 'stack settings' },
    h('div', { className: 'page-intro' }, h('h2', {}, 'Settings')),
    network(ctx),
    ctx.state.settings?.mainnetEnabled ? null : mainnetGate(ctx),
    autoLock(ctx),
    cardafin(ctx),
    password(ctx),
    phrase(ctx),
    walletsSection(ctx));
}

const section = (title, intro, ...body) => h('section', { className: 'card setting' },
  h('div', { className: 'setting-head' }, h('h3', {}, title), intro ? h('p', { className: 'muted' }, intro) : null),
  h('div', { className: 'setting-body' }, ...body));

function network(ctx) {
  const { network: current, settings } = ctx.state;
  const err = h('p', { className: 'error-text', role: 'alert' });
  const choice = (id, hint) => {
    const disabled = id === 'mainnet' && !settings?.mainnetEnabled;
    const input = h('input', {
      type: 'radio', name: 'network', value: id, checked: current === id, disabled,
      onchange: async () => {
        err.textContent = '';
        try { await ctx.call('network.set', { network: id }); toast(`Now on ${NETWORK_NAMES[id]}`); ctx.refresh(); } catch (x) { err.textContent = errorText(x); ctx.refresh(); }
      },
    });
    return h('label', { className: `choice${disabled ? ' off' : ''}` }, input, h('span', {}, h('b', {}, NETWORK_NAMES[id]), h('small', { className: 'muted block' }, hint)));
  };
  const server = h('input', { className: 'input mono-input', id: 'dev-server', type: 'url', value: settings?.devServer ?? 'http://localhost:8787', spellcheck: false });
  const save = h('button', { className: 'btn btn-ghost btn-md', type: 'submit' }, 'Save');
  const devForm = h('form', { className: 'inline-form' },
    h('div', { className: 'field grow' }, h('label', { htmlFor: 'dev-server' }, 'Dev console server'), server), save);
  devForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    try { new URL(server.value); } catch { err.textContent = 'That is not a URL.'; return; }
    busy(save, true);
    try { await ctx.call('settings.set', { devServer: server.value.replace(/\/+$/, '') }); toast('Saved'); ctx.refresh(); } catch (x) { err.textContent = errorText(x); busy(save, false); }
  });
  return section('Network', null,
    h('div', { className: 'choices', role: 'radiogroup', 'aria-label': 'Network' },
      choice('preview', 'Test network. Free test ADA.'),
      choice('preprod', 'Test network that mirrors mainnet.'),
      choice('dev', 'The cardafin dev console on your machine.'),
      choice('mainnet', settings?.mainnetEnabled ? 'Real ADA.' : 'Real ADA. Enable it below first.')),
    current === 'dev' ? devForm : null,
    err);
}

function mainnetGate(ctx) {
  const typed = h('input', { className: 'input', id: 'mainnet-typed', autocomplete: 'off', spellcheck: false, placeholder: MAINNET_PHRASE });
  const go = h('button', { className: 'btn btn-danger btn-md', type: 'submit', disabled: true }, 'Enable mainnet');
  typed.addEventListener('input', () => { go.disabled = !confirmsMainnet(typed.value); });
  const form = h('form', { className: 'inline-form' },
    h('div', { className: 'field grow' }, h('label', { htmlFor: 'mainnet-typed' }, `Type ${MAINNET_PHRASE}`), typed), go);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!confirmsMainnet(typed.value)) return;
    busy(go, true);
    try { await ctx.call('settings.set', { mainnetEnabled: true, confirm: 'I UNDERSTAND' }); toast('Mainnet enabled'); ctx.refresh(); } catch (x) { toast(errorText(x), { error: true }); busy(go, false); }
  });
  return section('Enable mainnet', null,
    h('div', { className: 'notice warn' }, h('span', {},
      h('b', {}, 'The signing code is not hardened. '), 'It is not constant-time and has not been audited.', h('br'),
      'Use mainnet only with amounts you can afford to lose.')),
    form);
}

function autoLock(ctx) {
  const now = Number(ctx.state.settings?.autoLockMinutes ?? 15);
  const options = [...new Set([5, 15, 30, 60, 240, now])].sort((a, b) => a - b);
  const select = h('select', {
    className: 'input', id: 'auto-lock',
    onchange: async (e) => {
      try { await ctx.call('settings.set', { autoLockMinutes: Number(e.target.value) }); toast('Saved'); ctx.refresh(); } catch (x) { toast(errorText(x), { error: true }); }
    },
  }, ...options.map((m) => h('option', { value: String(m), selected: m === now }, m < 60 ? `${m} minutes` : `${m / 60} ${m === 60 ? 'hour' : 'hours'}`)));
  return section('Auto-lock', 'Lock after this long without use. Every signature asks for the password anyway.',
    h('div', { className: 'field narrow' }, h('label', { htmlFor: 'auto-lock' }, 'Lock after'), select));
}

function password(ctx) {
  const old = passwordField('pw-old', 'Current password');
  const next = h('input', { className: 'input', id: 'pw-new', type: 'password', autocomplete: 'new-password', minLength: 8, required: true });
  const again = h('input', { className: 'input', id: 'pw-again', type: 'password', autocomplete: 'new-password', required: true });
  const err = h('p', { className: 'error-text', role: 'alert' });
  const go = h('button', { className: 'btn btn-ghost btn-md', type: 'submit' }, 'Change password');
  const form = h('form', { className: 'grid-form' },
    old.el,
    h('div', { className: 'field' }, h('label', { htmlFor: 'pw-new' }, 'New password'), next),
    h('div', { className: 'field' }, h('label', { htmlFor: 'pw-again' }, 'New password again'), again),
    h('div', { className: 'form-end' }, go), err);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.textContent = '';
    if (next.value.length < 8) { err.textContent = 'Use at least 8 characters.'; return; }
    if (next.value !== again.value) { err.textContent = 'The new passwords do not match.'; return; }
    busy(go, true);
    try {
      await ctx.call('vault.changePassword', { oldPassword: old.input.value, newPassword: next.value });
      form.reset();
      toast('Password changed');
    } catch (x) { err.textContent = errorText(x); } finally { busy(go, false); }
  });
  return section('Password', 'Unlocks the wallet and approves every signature.', form);
}

function phrase(ctx) {
  const wallets = ctx.state.wallets.filter((w) => w.kind === 'hd');
  if (!wallets.length) return null;
  const active = wallets.find((w) => w.id === ctx.state.active?.walletId) ?? wallets[0];
  const which = h('select', { className: 'input', id: 'phrase-wallet' }, ...wallets.map((w) => h('option', { value: w.id, selected: w === active }, w.name)));
  const pw = passwordField('phrase-pw');
  const err = h('p', { className: 'error-text', role: 'alert' });
  const go = h('button', { className: 'btn btn-ghost btn-md', type: 'submit' }, 'Show phrase');
  const out = h('div', { className: 'phrase-out' });
  const hide = () => { out.replaceChildren(); form.hidden = false; };
  const form = h('form', { className: 'grid-form' },
    wallets.length > 1 ? h('div', { className: 'field' }, h('label', { htmlFor: 'phrase-wallet' }, 'Wallet'), which) : null,
    pw.el, h('div', { className: 'form-end' }, go), err);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.textContent = '';
    busy(go, true);
    try {
      let { words } = await ctx.call('vault.revealMnemonic', { walletId: which.value, password: pw.input.value });
      pw.input.value = '';
      form.hidden = true;
      out.replaceChildren(
        h('ol', { className: 'phrase' }, ...words.map((w) => h('li', {}, w))),
        h('button', { className: 'btn btn-ghost btn-md', type: 'button', onclick: hide }, 'Hide'));
      words = null;
    } catch (x) { err.textContent = errorText(x); } finally { busy(go, false); }
  });
  // Hidden again when the person leaves the page, or the tab.
  ctx.onLeave(hide);
  const onHidden = () => { if (document.visibilityState === 'hidden') hide(); };
  document.addEventListener('visibilitychange', onHidden);
  ctx.onLeave(() => document.removeEventListener('visibilitychange', onHidden));
  return section('Recovery phrase', 'Anyone with these words owns the wallet. Show them only where no one can see.', form, out);
}

function cardafin(ctx) {
  const link = ctx.state.cardafin ?? {};
  if (link.linked) {
    const go = h('button', { className: 'btn btn-ghost btn-md', type: 'button' }, 'Unlink');
    go.addEventListener('click', async () => {
      busy(go, true);
      try { await ctx.call('cardafin.unlink'); toast('Unlinked'); ctx.refresh(); } catch (x) { toast(errorText(x), { error: true }); busy(go, false); }
    });
    return section('cardafin', null,
      h('div', { className: 'linked' },
        h('span', { className: 'avatar sm' }, (link.username || '?').charAt(0).toUpperCase()),
        h('div', { className: 'grow' }, h('b', {}, `@${link.username}`), h('small', { className: 'muted block' }, `Linked on ${hostOf(link.server)}. Pay @usernames, see payments to you.`)),
        go));
  }
  const server = h('input', { className: 'input mono-input', id: 'cf-server', type: 'url', value: defaultServer(ctx), spellcheck: false });
  const pw = passwordField('cf-pw');
  const err = h('p', { className: 'error-text', role: 'alert' });
  const go = h('button', { className: 'btn btn-primary btn-md', type: 'submit' }, 'Link to cardafin');
  const form = h('form', { className: 'grid-form' },
    h('div', { className: 'field' }, h('label', { htmlFor: 'cf-server' }, 'Server'), server),
    pw.el, h('div', { className: 'form-end' }, go), err);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.textContent = '';
    busy(go, true);
    try {
      const { username } = await ctx.call('cardafin.link', { password: pw.input.value, server: server.value.replace(/\/+$/, '') });
      toast(`Linked as @${username}`);
      ctx.refresh();
    } catch (x) { err.textContent = errorText(x); busy(go, false); }
  });
  return section('cardafin', `Signs in with ${ctx.accountLabel()}. The account must already be on your cardafin profile.`, form);
}

function defaultServer(ctx) {
  const { cardafin: link, network, settings } = ctx.state;
  if (link?.server) return link.server;
  return network === 'dev' ? settings?.devServer ?? 'http://localhost:8787' : 'https://cardafin.com';
}

const hostOf = (url) => { try { return new URL(url).host; } catch { return url ?? ''; } };
