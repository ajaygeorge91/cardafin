// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Your wallets, on their own page (the profile links here): every asset as
// an equal row, Send and Receive, every wallet and account, and what moved.

import { messageOf } from './api.mjs';
import { activateAccount, attachWallet, formatAda, formatQuantity, myProfile, myWallets, pasteAccountKey, paymentActivity } from './auth.mjs';
import { assetCount, assetTable } from './holdings.mjs';
import { showSignedIn } from './nav.mjs';
import { renderReceive } from './receive.mjs';
import { discoverWallets } from './wallet.mjs';
import { browserSigners, signState, signTag } from './signer.mjs';
import { accessTag, accountName, kindName, provenanceText, walletBadge } from './wallets-ui.mjs';

const $ = (selector) => document.querySelector(selector);
const dateFmt = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

let profile;
let overview = { wallets: [], portfolio: { lovelace: '0', lockedLovelace: '0', tokens: [], nfts: [], policies: [], utxoCount: 0 }, watching: { lovelace: '0' }, epoch: null, tracking: { accounts: 0, watchOnly: 0 } };
let activity = { items: [], attemptsToday: 0 };
/** What the last attach did, for the line at the top. */
let lastAttach = null;

function toast(text) {
  const el = $('#toast');
  el.textContent = text;
  el.classList.add('show');
  setTimeout(() => el.classList.remove('show'), 2600);
}

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c !== undefined && c !== null));
  return node;
}

function ago(ms) {
  if (!ms) return 'never';
  const minutes = Math.round((Date.now() - ms) / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 60 * 24) return `${Math.round(minutes / 60)} h ago`;
  return dateFmt.format(ms);
}


function accountRow(wallet, a, current) {
  const row = el('a', { className: 'acct-row', href: `/wallet?id=${encodeURIComponent(wallet.id)}#${encodeURIComponent(a.rewardAddress)}`, title: a.rewardAddress },
    el('span', { className: 'what' },
      el('b', { textContent: accountName(a) }),
      a.linked ? undefined : accessTag(a),
      a.inbox ? el('span', { className: 'tag', title: 'Payments to you land here, each at a one-time address', textContent: 'Inbox' }) : undefined,
      current ? el('span', { className: 'tag blue', textContent: 'signed in with this' }) : undefined,
      a.hasAccountKey ? undefined : el('span', { className: 'tag amber', title: 'Only its stake address is known', textContent: 'No account key' })),
    el('span', { className: 'pool', textContent: a.poolTicker ?? 'Not staked' }));
  row.dataset.account = a.accountIndex === null ? '' : String(a.accountIndex);
  row.dataset.stake = a.rewardAddress;
  return row;
}

function availableRow(wallet, a) {
  const add = el('button', { type: 'button', className: 'btn btn-ghost btn-sm', textContent: 'Add' });
  add.addEventListener('click', async () => {
    add.disabled = true;
    try {
      await activateAccount(a.rewardAddress);
      toast(`${accountName(a)} added.`);
      await load();
    } catch (error) {
      toast(messageOf(error));
      add.disabled = false;
    }
  });
  const row = el('div', { className: 'acct-row available', title: a.rewardAddress },
    el('span', { className: 'what' }, el('b', { textContent: accountName(a) }), el('span', { textContent: 'unused' })),
    add);
  row.dataset.available = a.accountIndex === null ? '' : String(a.accountIndex);
  return row;
}

function renderWallets() {
  const list = $('#wallets');
  list.replaceChildren();
  const link = $('#tracked-link');
  link.hidden = overview.wallets.length === 0;
  const t = overview.tracking ?? { accounts: 0, watchOnly: 0 };
  link.textContent = `Every tracked address (${t.accounts} account${t.accounts === 1 ? '' : 's'})`;
  if (overview.wallets.length === 0) {
    list.append(el('p', { className: 'empty', textContent: 'No wallets yet.' }));
    return;
  }
  const signedInWith = profile.session.signedInWith;
  for (const wallet of overview.wallets) {
    const n = assetCount(wallet.portfolio);
    const what = kindName(wallet) ?? (wallet.provenance?.sources?.length === 1 && wallet.provenance.sources[0] === 'paste' ? 'Account key' : null);
    const head = el('a', { className: 'group-head', href: `/wallet?id=${encodeURIComponent(wallet.id)}`, title: provenanceText(wallet) },
      walletBadge(wallet, 'wallet-mark'),
      el('div', { className: 'grow' },
        el('b', { textContent: wallet.name }),
        el('small', { textContent: [what, `${n} asset${n === 1 ? '' : 's'}`].filter(Boolean).join(' · ') })));
    const rows = el('div', { className: 'acct-rows' },
      ...wallet.stakeAccounts.map((a) => accountRow(wallet, a, signedInWith.kind === 'wallet' && signedInWith.value === a.rewardAddress)),
      ...(wallet.available ?? []).map((a) => availableRow(wallet, a)));
    const group = el('div', { className: 'group' }, head, rows);
    group.dataset.walletGroup = wallet.id;
    group.dataset.name = wallet.name;
    group.dataset.stakeAddresses = [...wallet.stakeAccounts, ...(wallet.available ?? [])].map((a) => a.rewardAddress).join(' ');
    list.append(group);
  }
}

// --- assets, payments and receiving --------------------------------------------------------------

/** Every token and NFT this page knows about, by unit: for naming what moved. */
function knownAssets() {
  const known = new Map();
  for (const p of [overview.portfolio, ...overview.wallets.map((w) => w.portfolio)]) {
    for (const t of [...(p?.tokens ?? []), ...(p?.nfts ?? [])]) known.set(t.unit, t);
  }
  return known;
}

function assetText(assets) {
  const known = knownAssets();
  const parts = [];
  if (assets.lovelace) parts.push(`${formatAda(assets.lovelace)} ADA`);
  let other = 0;
  for (const [unit, q] of Object.entries(assets)) {
    if (unit === 'lovelace') continue;
    const t = known.get(unit);
    if (!t) other += 1;
    else parts.push(t.kind === 'nft' ? t.name : `${formatQuantity(q, t.decimals)} ${t.ticker ?? t.name}`);
  }
  if (other) parts.push(`${other} token${other === 1 ? '' : 's'}`);
  return parts.join(' + ');
}

function renderActivity() {
  const list = $('#activity');
  const items = activity.items.filter((i) => i.status !== 'cancelled').slice(0, 8);
  if (items.length === 0) {
    list.replaceChildren(el('p', { className: 'empty', textContent: 'Nothing sent or received yet.' }));
    return;
  }
  list.replaceChildren(...items.map((i) => {
    const verb = i.direction === 'sent' ? `Sent to ${i.counterpart}` : i.direction === 'received' ? `From ${i.counterpart}` : `Moved to ${i.counterpart}`;
    const when = ago(i.paidAt ?? i.createdAt);
    const status = i.status === 'paid' ? when : i.status === 'open' ? 'waiting for your signature' : i.status === 'expired' ? 'not signed in time' : i.status;
    const sign = i.direction === 'received' ? '+' : i.direction === 'sent' ? '−' : '';
    const row = el('div', { className: 'act' },
      el('div', {}, el('b', { textContent: verb }), el('small', { textContent: [status, i.note ? `“${i.note}”` : null].filter(Boolean).join(' · ') })),
      el('div', { className: 'amt' }, `${sign}${assetText(i.assets)}`, i.status === 'paid' ? undefined : el('small', { textContent: i.status })));
    row.dataset.payment = i.id;
    row.dataset.status = i.status;
    return row;
  }));
}

/** Which wallets hold a unit ("lovelace" for ADA). */
function holders(unit) {
  if (unit === 'lovelace') return overview.wallets.filter((w) => w.stakeAccounts.some((a) => a.linked && BigInt(a.lovelace) > 0n)).map((w) => w.name);
  if (unit === 'nfts') return overview.wallets.filter((w) => w.portfolio.nfts.length).map((w) => w.name);
  return overview.wallets.filter((w) => w.portfolio.tokens.some((t) => t.unit === unit)).map((w) => w.name);
}

function renderPortfolio() {
  $('#totals').replaceChildren(assetTable(overview.portfolio, {
    heldIn: holders,
    action: (unit, kind) => (kind === 'nft' ? undefined : el('a', { className: 'act-link', href: `/send?unit=${encodeURIComponent(unit)}`, textContent: 'Send' })),
    empty: overview.wallets.length ? 'Nothing on accounts proven yours yet.' : 'Add a wallet to see its assets.',
  }));
  const watching = BigInt(overview.watching?.lovelace ?? 0);
  $('#watching').hidden = watching === 0n;
  $('#watching').textContent = `Also watching ${formatAda(watching)} ADA on watch-only accounts, not counted above.`;
}

function renderHero() {
  const n = overview.wallets.length;
  const assets = assetCount(overview.portfolio);
  $('#total-sub').textContent = n ? `${assets} asset${assets === 1 ? '' : 's'} in ${n} wallet${n === 1 ? '' : 's'}` : 'No wallets yet.';
  $('#send-btn').hidden = n === 0;
  $('#receive-btn').hidden = n === 0;
}

function showWelcome() {
  const welcome = $('#welcome');
  if (lastAttach) {
    welcome.hidden = false;
    $('#welcome-text').replaceChildren(el('b', { textContent: 'Wallet added. ' }), `${attachedSummary(lastAttach)}.`);
  } else welcome.hidden = true;
}

/** Which accounts a wallet in this browser can sign for now — asked without opening any window. */
async function renderSigners() {
  const note = $('#sign-note');
  const signers = await browserSigners();
  let now = 0;
  for (const row of document.querySelectorAll('.acct-row[data-stake]')) {
    const group = overview.wallets.find((w) => w.stakeAccounts.some((a) => a.rewardAddress === row.dataset.stake));
    const a = group?.stakeAccounts.find((x) => x.rewardAddress === row.dataset.stake);
    if (!a) continue;
    const st = signState({ ...a, walletName: group.name }, signers);
    row.querySelector('.tag.sign')?.remove();
    if (st.state === 'now') {
      now += 1;
      row.querySelector('.what')?.append(el('span', { className: 'tag blue sign', title: st.text, textContent: signTag('now') }));
    }
  }
  if (!overview.wallets.length) {
    note.hidden = true;
    return;
  }
  const again = el('button', { type: 'button', className: 'btn btn-quiet btn-sm', textContent: 'Check again' });
  again.addEventListener('click', renderSigners);
  note.hidden = false;
  if (!signers.length) {
    note.replaceChildren(el('span', { textContent: 'No wallet connected in this browser.' }), again);
  } else {
    const on = signers.map((s) => `${s.name}${s.walletName ? ` is on “${s.walletName}”` : ''}`).join('; ');
    note.replaceChildren(el('span', { textContent: `${on}: signs for ${now} account${now === 1 ? '' : 's'}.` }), again);
  }
}

/** Development only: top an account up from the test network's faucet. */
async function renderDevFund() {
  try {
    if (!(await fetch('/dev/config')).ok) return;
  } catch {
    return;
  }
  const box = $('#dev-fund');
  const accounts = overview.wallets.flatMap((w) => w.stakeAccounts.map((a) => ({ rewardAddress: a.rewardAddress, label: `${w.name} · ${accountName(a)}` })));
  if (!accounts.length) return;
  box.hidden = false;
  const keep = $('#dev-fund-to').value;
  $('#dev-fund-to').replaceChildren(...accounts.map((a) => el('option', { value: a.rewardAddress, textContent: a.label })));
  if (keep) $('#dev-fund-to').value = keep;
}

$('#dev-fund-go').addEventListener('click', async () => {
  const b = $('#dev-fund-go');
  b.disabled = true;
  try {
    const res = await fetch('/testnet/api/fund', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ rewardAddress: $('#dev-fund-to').value, ada: Number($('#dev-fund-ada').value) }) });
    const body = await res.json();
    if (!res.ok) throw new Error(body.error?.message ?? 'could not add test ada');
    toast(`Added ${$('#dev-fund-ada').value} test ADA.`);
    await load();
  } catch (error) {
    toast(messageOf(error));
  } finally {
    b.disabled = false;
  }
});

function render() {
  renderHero();
  renderWallets();
  renderSigners();
  renderDevFund();
  renderPortfolio();
  renderActivity();
  showWelcome();
}

async function load() {
  try {
    profile = await myProfile();
  } catch {
    location.replace('/signin');
    return;
  }
  if (profile.needs === 'username') {
    location.replace('/signin');
    return;
  }
  try {
    [overview, activity] = await Promise.all([myWallets(), paymentActivity()]);
  } catch {
    // wallet management unavailable on this server
  }
  render();
  $('#main').hidden = false;
  if (!$('#receive-card').hidden) await openReceive();
}

async function openReceive() {
  const balances = new Map(overview.wallets.flatMap((w) => w.stakeAccounts.map((a) => [a.rewardAddress, a.lovelace])));
  await renderReceive($('#receive'), { balances });
}

$('#receive-btn').addEventListener('click', async () => {
  const card = $('#receive-card');
  card.hidden = !card.hidden;
  if (!card.hidden) {
    await openReceive();
    card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
});

// --- adding a wallet: connect one, or paste an account key ---------------------------------

function showTab(tab) {
  for (const b of $('#add-tabs').children) b.classList.toggle('on', b.dataset.tab === tab);
  $('#tab-connect').hidden = tab !== 'connect';
  $('#tab-paste').hidden = tab !== 'paste';
  $('#add-error').textContent = '';
  if (tab === 'paste') $('#paste-key').focus();
}
for (const b of $('#add-tabs').children) b.addEventListener('click', () => showTab(b.dataset.tab));

function attachedSummary(result) {
  const names = (list) => list.map((i) => (i === null ? 'its account' : `Account ${i}`)).join(', ');
  const parts = [`${result.wallet.name}: ${names(result.listed)}`];
  if (result.available.length) parts.push(`${names(result.available)} available`);
  return parts.join(' · ');
}

$('#add-wallet').addEventListener('click', () => {
  const panel = $('#add-panel');
  panel.hidden = !panel.hidden;
  if (panel.hidden) return;
  showTab('connect');
  const list = $('#wallet-list');
  const wallets = discoverWallets(window.cardano);
  list.replaceChildren();
  if (wallets.length === 0) {
    list.append(el('p', { className: 'notice', textContent: 'No Cardano wallet in this browser. Install one and reload, or paste an account key.' }));
    return;
  }
  for (const wallet of wallets) {
    const button = el('button', { type: 'button', className: 'wallet-btn' },
      typeof wallet.icon === 'string' && wallet.icon.startsWith('data:image/') ? el('img', { src: wallet.icon, alt: '' }) : el('span', { className: 'wallet-icon', textContent: wallet.name.charAt(0) }),
      el('span', { textContent: wallet.name }),
      el('span', { className: 'go', textContent: 'Connect' }));
    button.addEventListener('click', async () => {
      $('#add-error').textContent = '';
      button.disabled = true;
      try {
        const attached = await attachWallet(wallet);
        lastAttach = attached;
        toast(`${attached.wallet.name} added.`);
        $('#add-panel').hidden = true;
        await load();
      } catch (error) {
        $('#add-error').textContent = messageOf(error);
      } finally {
        button.disabled = false;
      }
    });
    list.append(button);
  }
});

$('#tab-paste').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('#add-error').textContent = '';
  const raw = $('#paste-index').value.trim();
  try {
    const r = await pasteAccountKey($('#paste-key').value, raw !== '' ? { accountIndex: Number(raw) } : {});
    $('#paste-key').value = '';
    $('#add-panel').hidden = true;
    lastAttach = null;
    toast(r.existing ? 'Key added: every address is visible.' : r.watchOnly ? 'Added watch-only: not counted until proven.' : 'Account key added.');
    await load();
  } catch (error) {
    $('#add-error').textContent = messageOf(error);
  }
});

await load();
if (new URLSearchParams(location.search).has('receive')) $('#receive-btn').click();
if (new URLSearchParams(location.search).has('add')) $('#add-wallet').click();
showSignedIn();
