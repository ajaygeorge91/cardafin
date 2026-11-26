// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The full view: the wallet in a browser tab. A hash router over the pages in
// ui/app/*.js; the shell (sidebar, header, unlock card) lives here.

import { $, h, call, toast, errorText } from './kit.js';
import { NAV, NETWORK_NAMES, isTestNetwork, mintUrl, parseRoute, routeHash } from './app/logic.js';
import { askPassword, busy, passwordField } from './app/ui.js';

const pages = {
  portfolio: () => import('./app/portfolio.js'),
  activity: () => import('./app/activity.js'),
  nfts: () => import('./app/nfts.js'),
  staking: () => import('./app/staking.js'),
  'address-book': () => import('./app/address-book.js'),
  sites: () => import('./app/sites.js'),
  settings: () => import('./app/settings.js'),
  wallets: () => import('./app/wallets.js'),
  send: () => import('./app/send.js'),
  receive: () => import('./app/receive.js'),
};

const TITLES = { send: 'Send', receive: 'Receive' };

let state = null;
let renderId = 0;
let leaving = []; // cleanups the current page registered (e.g. hide the recovery phrase)

const ctx = {
  get state() { return state; },
  call,
  go: (page, arg, query) => { location.hash = routeHash(page, arg, query); },
  /** Re-read state and redraw everything. */
  refresh: () => render(),
  onLeave: (fn) => leaving.push(fn),
  activeWallet: () => state?.wallets.find((w) => w.id === state.active?.walletId) ?? state?.wallets[0] ?? null,
  activeAccount() {
    const w = this.activeWallet();
    return w?.accounts.find((a) => a.index === state.active?.account) ?? w?.accounts[0] ?? null;
  },
  /** 'Grace · Account 0' */
  accountLabel() { const w = this.activeWallet(); const a = this.activeAccount(); return [w?.name, a?.name].filter(Boolean).join(' · '); },
};

async function render() {
  const id = ++renderId;
  for (const fn of leaving.splice(0)) { try { fn(); } catch { /* a cleanup never blocks the next page */ } }
  try {
    state = await call('state.get');
  } catch (e) {
    $('#content').replaceChildren(h('div', { className: 'notice warn' }, errorText(e)));
    return;
  }
  if (id !== renderId) return;
  const route = parseRoute(location.hash);
  drawSidebar(route);
  const content = $('#content');
  const head = $('#head');

  if (state.status === 'new') {
    head.hidden = true;
    content.replaceChildren(firstRun());
    return;
  }
  if (state.status !== 'unlocked') {
    head.hidden = true;
    content.replaceChildren(unlockCard());
    queueMicrotask(() => document.querySelector('#unlock-pw')?.focus());
    return;
  }

  drawHeader(route);
  head.hidden = false;
  document.title = `${TITLES[route.page] ?? NAV.find(([p]) => p === route.page)?.[1] ?? 'Wallet'} · Cardafin Wallet`;
  try {
    const mod = await pages[route.page]();
    if (id !== renderId) return;
    const el = await mod.render(ctx, route);
    if (id !== renderId) return;
    content.replaceChildren(el);
  } catch (e) {
    if (e?.code === 'LOCKED') return render();
    if (id === renderId) content.replaceChildren(h('div', { className: 'notice warn', role: 'alert' }, errorText(e)));
  }
}

function drawSidebar(route) {
  const list = $('#wallet-list');
  const wallets = state.wallets ?? [];
  list.replaceChildren(...wallets.map((w) => {
    const on = w.id === state.active?.walletId;
    const meta = w.kind === 'watch' ? 'Watch-only' : `HD · ${w.accounts.length} ${w.accounts.length === 1 ? 'account' : 'accounts'}`;
    return h('button', {
      className: `side-wallet${on ? ' on' : ''}${w.kind === 'watch' ? ' watch' : ''}`, type: 'button', 'aria-current': on ? 'true' : null,
      disabled: state.status !== 'unlocked' && !on,
      onclick: async () => {
        if (on || state.status !== 'unlocked') return;
        try { await call('active.set', { walletId: w.id, account: w.accounts[0]?.index ?? 0 }); render(); } catch (e) { toast(errorText(e), { error: true }); }
      },
    }, h('span', { className: 'side-wallet-mark', 'aria-hidden': 'true' }, (w.name || '?').charAt(0).toUpperCase()),
    h('span', { className: 'side-wallet-name' }, w.name),
    h('span', { className: 'side-wallet-meta' }, meta));
  }));

  $('#nav').replaceChildren(...NAV.map(([page, label]) => h('a', {
    href: routeHash(page), 'aria-current': route.page === page ? 'page' : null,
  }, label)));
  // On phones the nav is a scrolling row: keep the current page in sight.
  if (matchMedia('(max-width: 900px)').matches) $('#nav').querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  const lock = $('#lock');
  lock.hidden = state.status !== 'unlocked';
  lock.onclick = async () => { await call('vault.lock'); render(); };
}

function drawHeader(route) {
  const wallet = ctx.activeWallet();
  const net = state.network;
  const tag = h('span', { className: `tag ${isTestNetwork(net) ? 'amber' : 'blue'}` }, NETWORK_NAMES[net] ?? net);

  const pills = h('div', { className: 'pills', role: 'group', 'aria-label': 'Accounts' },
    ...(wallet?.kind === 'watch' ? [] : wallet?.accounts ?? []).map((a) => {
      const on = a.index === state.active?.account;
      return h('button', {
        className: `pill${on ? ' on' : ''}`, type: 'button', 'aria-pressed': String(on),
        onclick: async () => { if (!on) { await call('active.set', { walletId: wallet.id, account: a.index }); render(); } },
      }, a.name);
    }),
    wallet?.kind === 'hd' ? h('button', { className: 'pill add', type: 'button', onclick: addAccount }, '+ Account') : null);

  const watch = wallet?.kind === 'watch';
  const mint = mintUrl(state.cardafin);
  const actions = h('div', { className: 'actions' },
    watch ? null : h('a', { className: `btn btn-primary btn-md`, href: routeHash('send'), 'aria-current': route.page === 'send' ? 'page' : null }, 'Send'),
    h('a', { className: 'btn btn-ghost btn-md', href: routeHash('receive'), 'aria-current': route.page === 'receive' ? 'page' : null }, 'Receive'),
    mint && !watch ? h('a', { className: 'btn btn-ghost btn-md', href: mint, target: '_blank', rel: 'noopener' }, 'Mint') : null);

  $('#head').replaceChildren(
    h('div', { className: 'head-who' },
      h('div', { className: 'head-title' }, h('h1', {}, wallet?.name ?? 'Wallet'), tag, watch ? h('span', { className: 'tag' }, 'Watch-only') : null),
      pills),
    actions);
}

async function addAccount() {
  const wallet = ctx.activeWallet();
  const res = await askPassword({
    title: 'Add an account',
    text: `A new account in ${wallet.name}, from the same recovery phrase.`,
    confirm: 'Add account',
    action: (password) => call('accounts.add', { walletId: wallet.id, password }),
  });
  if (!res) return;
  await call('active.set', { walletId: wallet.id, account: res.index });
  toast('Account added');
  render();
}

function unlockCard() {
  const pw = passwordField('unlock-pw');
  const err = h('p', { className: 'error-text', role: 'alert' });
  const go = h('button', { className: 'btn btn-primary btn-block', type: 'submit' }, 'Unlock');
  const form = h('form', { className: 'card unlock' },
    h('img', { src: 'mark.svg', alt: '', width: 40, height: 40 }),
    h('h1', {}, 'Unlock your wallet'),
    h('p', { className: 'muted' }, 'Enter your password to see your wallets.'),
    pw.el, err, go);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.textContent = '';
    busy(go, true);
    try { await call('vault.unlock', { password: pw.input.value }); render(); } catch (x) { err.textContent = errorText(x); busy(go, false); pw.input.select(); }
  });
  return h('div', { className: 'center' }, form);
}

function firstRun() {
  return h('div', { className: 'center' }, h('div', { className: 'card unlock' },
    h('img', { src: 'mark.svg', alt: '', width: 40, height: 40 }),
    h('h1', {}, 'No wallet yet'),
    h('p', { className: 'muted' }, 'Create a new wallet or import one with its recovery phrase.'),
    h('a', { className: 'btn btn-primary btn-block', href: 'welcome.html' }, 'Get started')));
}

addEventListener('hashchange', () => { render(); $('#main').focus({ preventScroll: true }); scrollTo(0, 0); });
// The background may lock while this tab is open; check again when the person comes back.
addEventListener('visibilitychange', async () => {
  if (document.visibilityState !== 'visible' || !state) return;
  const now = await call('state.get').catch(() => null);
  if (now && now.status !== state.status) render();
});
render();
