// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Every address cardafin tracks for this profile, in one list: which
// wallet and account, which kind, which path, used or not, what it holds.
// Filter it; export what you see as CSV or JSON.

/** Lovelace (string or bigint) as an exact ADA decimal: "1520.500000". */
export function exactAda(lovelace) {
  const n = BigInt(lovelace);
  const sign = n < 0n ? '-' : '';
  const abs = n < 0n ? -n : n;
  return `${sign}${abs / 1_000_000n}.${String(abs % 1_000_000n).padStart(6, '0')}`;
}

export const CSV_COLUMNS = ['wallet', 'account', 'kind', 'path', 'address', 'status', 'where', 'ada', 'lovelace', 'rewards_ada', 'tokens', 'nfts', 'stake_address'];

/** One CSV cell: quoted when it must be, and never read as a formula by a spreadsheet. */
export function csvCell(value) {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(text) && !/^-?\d+(\.\d+)?$/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function toCsv(rows) {
  const lines = [CSV_COLUMNS.join(',')];
  for (const r of rows) {
    lines.push([
      r.walletName,
      r.accountIndex ?? '',
      r.kind,
      r.path ?? '',
      r.address,
      r.status,
      r.where,
      exactAda(r.lovelace),
      String(r.lovelace),
      exactAda(r.rewardsLovelace ?? 0),
      r.tokens,
      r.nfts,
      r.rewardAddress,
    ].map(csvCell).join(','));
  }
  return `${lines.join('\r\n')}\r\n`;
}

export const FILTERS = {
  all: { name: 'All', test: () => true },
  used: { name: 'Used', test: (r) => r.status === 'used' || r.status === 'used-empty' },
  funded: { name: 'Funded', test: (r) => BigInt(r.lovelace) > 0n || r.tokens + r.nfts > 0 || BigInt(r.rewardsLovelace ?? 0) > 0n },
  enterprise: { name: 'Enterprise', test: (r) => r.kind === 'enterprise' || r.kind === 'enterprise-change' },
  change: { name: 'Change', test: (r) => r.kind === 'change' || r.kind === 'enterprise-change' },
  stake: { name: 'Stake', test: (r) => r.kind === 'stake' },
  found: { name: 'Found further down', test: (r) => r.where === 'found' },
};

export function filterRows(rows, { filter = 'all', wallet = '' } = {}) {
  const f = FILTERS[filter] ?? FILTERS.all;
  return rows.filter((r) => f.test(r) && (!wallet || r.walletId === wallet));
}

async function page() {
  const { messageOf } = await import('./api.mjs');
  const { formatAda, shortAddress, trackedAddresses } = await import('./auth.mjs');
  const { el } = await import('./holdings.mjs');
  const { showSignedIn } = await import('./nav.mjs');
  const $ = (s) => document.querySelector(s);
  const KIND = { stake: 'stake', receive: 'receive', change: 'change', enterprise: 'enterprise', 'enterprise-change': 'enterprise change', base: 'base' };
  const STATUS = { registered: ['used', 'registered'], 'not-registered': ['unused', 'not registered'], used: ['used', 'used'], 'used-empty': ['empty', 'used · empty'], unused: ['unused', 'unused'] };
  let data;
  let filter = 'all';
  let wallet = '';

  function download(name, type, text) {
    const a = el('a', { href: URL.createObjectURL(new Blob([text], { type })), download: name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  function render() {
    const rows = filterRows(data.rows, { filter, wallet });
    const addresses = data.rows.filter((r) => r.kind !== 'stake').length;
    $('#summary').textContent = `${addresses.toLocaleString()} addresses in ${data.accounts} account${data.accounts === 1 ? '' : 's'} · ${data.used} used · ${data.funded} funded`;
    $('#chips').replaceChildren(...Object.entries(FILTERS).map(([key, f]) => {
      const b = el('button', { type: 'button', className: `chipf${key === filter ? ' on' : ''}`, textContent: `${f.name} ${filterRows(data.rows, { filter: key, wallet }).length}` });
      b.dataset.filter = key;
      b.addEventListener('click', () => { filter = key; render(); });
      return b;
    }));
    $('#export-csv').textContent = `Export CSV (${rows.length})`;
    $('#export-json').textContent = `Export JSON (${rows.length})`;
    $('#rows').replaceChildren(...rows.map((r) => {
      const [cls, text] = STATUS[r.status];
      const amount = r.kind === 'stake' ? (BigInt(r.rewardsLovelace) > 0n ? `${formatAda(r.rewardsLovelace)} rewards` : '—') : BigInt(r.lovelace) > 0n ? formatAda(r.lovelace) : r.status === 'unused' ? '—' : '0.00';
      const tr = el('tr', { className: `${r.status === 'unused' ? 'dim' : ''}${r.where === 'found' ? ' found' : ''}` },
        el('td', { className: 'who', textContent: `${r.walletName} · ${r.accountIndex ?? '?'}` }),
        el('td', {}, KIND[r.kind], r.where === 'found' ? el('span', { className: 'st found', textContent: 'found' }) : undefined),
        el('td', { className: 'path', textContent: r.path ?? '—' }),
        el('td', { className: 'addr', title: r.address, textContent: shortAddress(r.address, 14, 6) }),
        el('td', {}, el('span', { className: `st ${cls}`, textContent: text })),
        el('td', { className: 'amt', textContent: amount }));
      tr.dataset.kind = r.kind;
      return tr;
    }));
    $('#empty').hidden = rows.length > 0;
  }

  $('#wallet-filter').addEventListener('change', (e) => { wallet = e.target.value; render(); });
  $('#export-csv').addEventListener('click', () => download('cardafin-tracked-addresses.csv', 'text/csv;charset=utf-8', toCsv(filterRows(data.rows, { filter, wallet }))));
  $('#export-json').addEventListener('click', () => {
    const rows = filterRows(data.rows, { filter, wallet });
    download('cardafin-tracked-addresses.json', 'application/json', `${JSON.stringify({ exportedAt: new Date().toISOString(), filter, rows }, null, 2)}\n`);
  });

  try {
    data = await trackedAddresses();
  } catch (error) {
    if (error?.status === 401) {
      location.replace('/signin');
      return;
    }
    $('#main').hidden = false;
    $('#summary').textContent = messageOf(error);
    return;
  }
  const wallets = new Map(data.rows.map((r) => [r.walletId, r.walletName]));
  $('#wallet-filter').replaceChildren(el('option', { value: '', textContent: 'Every wallet' }), ...[...wallets].map(([value, name]) => el('option', { value, textContent: name })));
  render();
  $('#main').hidden = false;
  showSignedIn();
}

if (globalThis.document) await page();
