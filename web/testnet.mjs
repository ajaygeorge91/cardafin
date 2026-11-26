// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The test network harness page: look at the chain, change it.

import { formatAda, formatQuantity, shortAddress } from './auth.mjs';
import { el } from './holdings.mjs';

const $ = (s) => document.querySelector(s);
let overview;
const open = new Set();

function toast(text) {
  const t = $('#toast');
  t.textContent = text;
  t.classList.add('show');
  setTimeout(() => t.classList.remove('show'), 2600);
}

async function call(path, body) {
  const res = await fetch(`/testnet/api/${path}`, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error?.message ?? `failed (${res.status})`);
  return data;
}

function stat(value, label, extra = '') {
  return el('div', { className: `stat ${extra}` }, el('b', { textContent: value }), el('span', { textContent: label }));
}

function renderStats() {
  const s = overview.summary;
  $('#stats').replaceChildren(
    stat(String(s.epoch), 'epoch', 'epoch'),
    stat(String(s.transactions), 'transactions'),
    stat(String(s.addressesUsed), 'addresses used'),
    stat(`${formatAda(s.totalLovelace)} ₳`, 'ADA on the network'),
    stat(String(s.delegations), 'delegations'),
    stat(String(s.assets), 'asset kinds'),
  );
}

function copyKey(key, what) {
  const b = el('button', { type: 'button', textContent: 'Copy' });
  b.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(key);
      toast(`${what}: account key copied.`);
    } catch {
      toast('Could not copy: select the key by hand.');
    }
  });
  return b;
}

async function drawer(wallet) {
  const { addresses } = await call(`wallet?id=${wallet.id}`);
  const tokenName = (unit) => overview.assets.find((t) => t.unit === unit);
  return el('div', { className: 'table-box', style: 'max-height:420px;overflow:auto' },
    el('table', { className: 'data' },
      el('thead', {}, el('tr', {}, ...[['Account'], ['Kind'], ['Path'], ['Address'], ['ADA', 'r'], ['Assets']].map(([h, c]) => el('th', { className: c ?? '', textContent: h })))),
      el('tbody', {}, ...addresses.map((a) => el('tr', {},
        el('td', { textContent: String(a.position.account) }),
        el('td', { textContent: `${a.position.kind} · ${a.position.role === 'external' ? 'receive' : 'change'}` }),
        el('td', { className: 'mono', textContent: a.position.path }),
        el('td', { className: 'mono', title: a.address, textContent: shortAddress(a.address, 18, 8) }),
        el('td', { className: 'r', textContent: formatAda(a.lovelace) }),
        el('td', { textContent: Object.entries(a.assets).map(([u, q]) => { const t = tokenName(u); return t?.kind === 'nft' ? t.name : t ? `${formatQuantity(q, t.decimals)} ${t.ticker ?? t.name}` : 'unknown asset'; }).join(', ') || '—' }))))));
}

async function renderWallets() {
  const body = el('tbody');
  for (const w of overview.wallets) {
    const total = w.accounts.reduce((n, a) => n + BigInt(a.lovelace), 0n);
    const toggle = el('button', { type: 'button', className: 'btn btn-ghost btn-sm', textContent: open.has(w.id) ? 'Hide addresses' : 'Addresses' });
    const fund = el('button', { type: 'button', className: 'btn btn-quiet btn-sm', textContent: 'Send to…' });
    toggle.addEventListener('click', () => {
      if (open.has(w.id)) open.delete(w.id);
      else open.add(w.id);
      renderWallets();
    });
    fund.addEventListener('click', () => {
      $('#f-wallet').value = w.id;
      $('#f-address').value = '';
      $('#fund-form').scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
    w.accounts.forEach((a, i) => {
      const first = i === 0;
      const row = el('tr', {},
        el('td', {}, first ? el('div', { title: w.description }, el('b', { textContent: w.name }), el('small', { textContent: `${formatAda(total)} ₳ · ${w.accounts.length} account${w.accounts.length === 1 ? '' : 's'}` })) : ''),
        el('td', { textContent: `#${a.index}` }),
        el('td', {}, el('span', { className: `tag ${a.pool ? 'blue' : ''}`, textContent: a.pool ?? (a.registered ? 'registered' : 'not staked') }), el('small', { className: 'mono', title: a.rewardAddress, textContent: shortAddress(a.rewardAddress, 16, 6) })),
        el('td', { className: 'r', textContent: `${formatAda(a.lovelace)} ₳` }),
        el('td', { className: 'r', textContent: `${formatAda(a.rewardsLovelace)} ₳` }),
        el('td', { className: 'r', textContent: String(a.addressesUsed) }),
        el('td', {}, a.accountKey ? el('div', { className: 'keycell' }, el('span', { className: 'mono', title: a.accountKey, textContent: a.accountKey }), copyKey(a.accountKey, `${w.name} account ${a.index}`), el('a', { href: `/explorer?stake=${encodeURIComponent(a.rewardAddress)}`, textContent: 'Explorer' })) : ''),
        el('td', { className: 'nw' }, first ? el('div', { className: 'actions', style: 'flex-direction:column;align-items:flex-start;gap:4px' }, toggle, fund) : ''));
      if (first) row.dataset.wallet = w.id;
      body.append(row);
    });
    if (open.has(w.id)) body.append(el('tr', { className: 'sub' }, Object.assign(el('td', {}, await drawer(w)), { colSpan: 8 })));
  }
  for (const b of body.querySelectorAll('.keycell button, .keycell a')) b.classList.add('btn', 'btn-ghost', 'btn-sm');
  $('#wallets').replaceChildren(el('table', { className: 'data' },
    el('thead', {}, el('tr', {}, ...[['Wallet'], ['Account'], ['Stake'], ['ADA', 'r'], ['Rewards', 'r'], ['Addresses used', 'r'], ['Account key'], ['']].map(([h, c]) => el('th', { className: c ?? '', textContent: h })))),
    body));
}

function renderPools() {
  $('#pools').replaceChildren(...overview.pools.map((p) => el('tr', {},
    el('td', {}, el('b', { textContent: p.ticker }), ` ${p.name}`),
    el('td', { textContent: `${p.marginPercent}%` }),
    el('td', { textContent: `${formatAda(p.fixedCostLovelace)} ₳` }),
    el('td', { textContent: `${formatAda(p.pledgeLovelace).replace(/\.00$/, '')} ₳` }),
    el('td', {}, el('span', { className: `bar${p.saturationPercent > 100 ? ' over' : ''}` }, el('i', { style: `width:${Math.min(100, (p.saturationPercent / 130) * 100)}%` })), `${p.saturationPercent}%`),
    el('td', { textContent: String(p.testDelegators) }),
    el('td', {}, el('span', { className: `tag ${p.retiringEpoch === null ? 'green' : 'amber'}`, textContent: p.retiringEpoch === null ? 'active' : p.retiringEpoch <= overview.summary.epoch ? 'retired' : `retiring in ${p.retiringEpoch}` })))));
  const options = [el('option', { value: '', textContent: 'None (stop)' }), ...overview.pools.map((p) => el('option', { value: p.ticker, textContent: `${p.ticker} · ${p.name}` }))];
  const keep = $('#d-pool').value;
  $('#d-pool').replaceChildren(...options);
  $('#d-pool').value = keep || 'STAR';
}

function renderNotes() {
  $('#notes').replaceChildren(...overview.placements.map((p) => el('div', { className: 'note-row' },
    el('b', { textContent: overview.wallets.find((w) => w.id === p.wallet)?.name ?? p.wallet }),
    el('code', { textContent: `m/1852'/1815'/${p.account}'/${p.role === 'external' ? 0 : 1}/${p.index}${p.kind === 'enterprise' ? ' (enterprise)' : ''}` }),
    el('span', { className: 'muted', textContent: p.note }))));
}

function renderSelects() {
  const keepToken = $('#f-token').value;
  $('#f-token').replaceChildren(el('option', { value: '', textContent: 'None' }), ...overview.tokens.map((t) => el('option', { value: t.unit, textContent: `${t.ticker ?? t.name}${t.decimals ? ` (${t.decimals} decimals)` : ''}` })));
  if (keepToken) $('#f-token').value = keepToken;
  for (const id of ['#f-wallet', '#d-wallet', '#m-wallet']) {
    const keep = $(id).value;
    $(id).replaceChildren(...overview.wallets.map((w) => el('option', { value: w.id, textContent: w.name })));
    if (keep) $(id).value = keep;
  }
}

const KINDS = { payment: 'Payment', faucet: 'Faucet', mint: 'Mint', return: 'Returned to faucet', delegation: 'Certificate' };

function renderTxs() {
  const list = (overview.transactions ?? []).slice(0, 8);
  $('#txs').replaceChildren(...(list.length ? list.map((t) => el('a', { className: 'tx-row', href: `/explorer?tx=${t.txHash}` },
    el('b', { textContent: `${KINDS[t.kind] ?? t.kind} · ${t.inputs} coin${t.inputs === 1 ? '' : 's'} in · ${t.outputs.length} out` }),
    el('code', { textContent: `${t.txHash.slice(0, 16)}… · fee ${(Number(t.fee) / 1e6).toFixed(6)} ₳` }),
    el('div', { className: 'outs' }, ...t.outputs.map((o) => el('div', {},
      el('span', { textContent: o.position ? `${o.position.walletName} · account ${o.position.account} · ${o.position.kind} ${o.position.role === 'external' ? 'receive' : 'change'} #${o.position.index}` : `${o.address.slice(0, 22)}…` }),
      el('span', { textContent: `${(Number(o.lovelace) / 1e6).toFixed(2)} ₳${o.tokens ? ` + ${o.tokens} token${o.tokens === 1 ? '' : 's'}` : ''}` })))))) : [el('p', { className: 'muted', style: 'font-size:14px', textContent: 'None yet.' })]));
}

const joined = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium' });

async function renderUsers() {
  let users = [];
  try {
    ({ users } = await call('users'));
  } catch (error) {
    $('#users').replaceChildren(el('p', { className: 'muted', style: 'padding:0 24px 20px', textContent: `Could not load users: ${error.message}` }));
    return;
  }
  if (!users.length) {
    $('#users').replaceChildren(el('p', { className: 'muted', style: 'font-size:14px;padding:0 24px 20px', textContent: 'No one yet: sign up at /signin (the code arrives in the test inbox).' }));
    return;
  }
  const rows = users.map((u) => {
    const name = u.displayName ?? (u.username ? `@${u.username}` : 'No username yet');
    const profile = u.username ? `/@${u.username}` : null;
    const title = profile ? el('a', { href: profile, title: 'Public profile', textContent: name }) : el('span', { style: 'font-weight:600', textContent: name });
    const wallets = u.wallets.length
      ? el('div', { className: 'chips' }, ...u.wallets.map((w) => el('span', { className: 'chip', title: w.accounts.map((a) => `${a.testWallet ?? a.rewardAddress}${a.linked ? ' · signs in' : ''}${a.hasKey ? '' : ' · no account key'}`).join('\n') }, `${w.name} · ${w.accounts.length} acct${w.accounts.length === 1 ? '' : 's'}`, el('b', { textContent: `${formatAda(w.lovelace)} ₳` }))))
      : el('span', { className: 'muted', style: 'font-size:13px', textContent: 'No wallet yet: cannot be paid' });
    return el('tr', { className: 'user' },
      el('td', {}, el('div', { style: 'display:flex;align-items:center;gap:12px' },
        el('span', { className: 'avatar sm', textContent: (u.username ?? u.emails[0] ?? '?').charAt(0).toUpperCase() }),
        el('div', {}, title, el('small', { textContent: `${u.username ? `@${u.username} · ` : ''}joined ${joined.format(u.createdAt)}` })))),
      el('td', { className: 'mono', textContent: u.emails.join(', ') || '—' }),
      el('td', {}, wallets),
      el('td', { className: 'nw', textContent: `${u.signInWallets.length} wallet key${u.signInWallets.length === 1 ? '' : 's'} · ${u.activeSessions} session${u.activeSessions === 1 ? '' : 's'}` }),
      el('td', { className: 'r nw', textContent: `${formatAda(u.lovelace)} ₳` }));
  });
  $('#users').replaceChildren(el('table', { className: 'data' },
    el('thead', {}, el('tr', {}, ...[['User'], ['Email'], ['Wallets'], ['Sign-in keys · open'], ['ADA on wallets', 'r']].map(([h, c]) => el('th', { className: c ?? '', textContent: h })))),
    el('tbody', {}, ...rows)));
}

async function load() {
  overview = await call('overview');
  renderUsers();
  renderTxs();
  renderStats();
  renderSelects();
  renderPools();
  renderNotes();
  await renderWallets();
}

function target() {
  const address = $('#f-address').value.trim();
  if (address) return { address };
  return {
    wallet: $('#f-wallet').value,
    account: Number($('#f-account').value),
    kind: $('#f-kind').value,
    role: $('#f-role').value,
    index: Number($('#f-index').value),
  };
}

$('#fund-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const out = $('#fund-result');
  try {
    const body = { ...target(), ada: Number($('#f-ada').value) };
    if ($('#f-token').value) body.token = { unit: $('#f-token').value, quantity: Number($('#f-qty').value) };
    if ($('#f-nft').checked) body.nft = true;
    const { utxo, position } = await call('fund', body);
    out.hidden = false;
    out.textContent = `Sent → ${utxo.address}${position ? `\n${position.walletName} · ${position.path} (${position.kind})` : ''}`;
    toast('Funds sent.');
    await load();
  } catch (error) {
    out.hidden = false;
    out.textContent = `Failed: ${error.message}`;
  }
});

function syncMintKind() {
  const nft = $('#m-kind').value === 'nft';
  for (const n of document.querySelectorAll('[data-token-only]')) n.hidden = nft;
}
$('#m-kind').addEventListener('change', syncMintKind);

$('#mint-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const out = $('#mint-result');
  try {
    const address = $('#m-address').value.trim();
    const to = address ? { address } : { wallet: $('#m-wallet').value, account: Number($('#m-account').value), kind: 'base', role: 'external', index: 0 };
    const kind = $('#m-kind').value;
    const body = { ...to, kind, name: $('#m-name').value.trim() };
    if (kind === 'token') Object.assign(body, { ticker: $('#m-ticker').value.trim(), decimals: Number($('#m-decimals').value), quantity: Number($('#m-qty').value), ada: Number($('#m-ada').value) });
    const r = await call('mint', body);
    out.hidden = false;
    out.replaceChildren(`Minted → ${r.utxo.address}`, document.createElement('br'), `${r.fingerprint} · `, el('a', { href: `/explorer?asset=${r.unit}`, style: 'color:var(--blue)', textContent: 'see it in the explorer' }));
    toast('Minted.');
    await load();
  } catch (error) {
    out.hidden = false;
    out.textContent = `Failed: ${error.message}`;
  }
});

$('#empty').addEventListener('click', async () => {
  const out = $('#fund-result');
  try {
    const { address, taken } = await call('empty', target());
    out.hidden = false;
    out.textContent = `Emptied ${address}: took ${formatAda(taken.lovelace ?? 0)} ₳. It stays "used".`;
    await load();
  } catch (error) {
    out.hidden = false;
    out.textContent = `Failed: ${error.message}`;
  }
});

$('#delegate-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const out = $('#delegate-result');
  try {
    const pool = $('#d-pool').value || null;
    const r = await call('delegate', { wallet: $('#d-wallet').value, account: Number($('#d-account').value), pool });
    out.hidden = false;
    out.textContent = pool ? `Delegated ${r.rewardAddress} to ${pool}, from epoch ${r.delegatedSinceEpoch}.` : `Stopped delegating ${r.rewardAddress}.`;
    await load();
  } catch (error) {
    out.hidden = false;
    out.textContent = `Failed: ${error.message}`;
  }
});

$('#next-epoch').addEventListener('click', async () => {
  const { epoch } = await call('epoch', {});
  toast(`Epoch ${epoch}: rewards paid.`);
  await load();
});

$('#reset').addEventListener('click', async () => {
  await call('reset', {});
  open.clear();
  toast('Back to the seeded scenario.');
  await load();
});

await load();
