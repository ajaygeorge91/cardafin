// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Manage one wallet: its stake accounts (and the ones its wallet offered),
// every address by derivation path up to the tracking numbers, what is
// further down a chain, where each account stakes, and what its key tells.

import { messageOf } from './api.mjs';
import {
  activateAccount,
  attachWallet,
  delegateTo,
  forgetAccountKey,
  formatAda,
  pasteAccountKey,
  pools as listPools,
  proveAccount,
  setWalletMode,
  quoteMove,
  receiving,
  signAndSubmit,
  refreshFromWallet,
  removeStakeAccount,
  renameWallet,
  setTracking,
  setWalletKind,
  shortAddress,
  walletView,
} from './auth.mjs';
import { assetCount, assetTable, el } from './holdings.mjs';
import { showSignedIn } from './nav.mjs';
import { discoverWallets } from './wallet.mjs';
import { renderReceive } from './receive.mjs';
import { accessTag, accountName, KINDS, kindName, provenanceText, sourceText, walletBadge } from './wallets-ui.mjs';

const $ = (selector) => document.querySelector(selector);
const id = new URLSearchParams(location.search).get('id') ?? '';
const CHAINS = ['external', 'internal', 'enterprise', 'enterpriseInternal'];
const CHAIN_NAMES = { external: 'Receive', internal: 'Change', enterprise: 'Enterprise', enterpriseInternal: 'Enterprise change' };
const CHAIN_ROLE = { external: 0, internal: 1, enterprise: 0, enterpriseInternal: 1 };
const CHAIN_HELP = {
  external: ['#base', 'What is a receive address?'],
  internal: ['#change', 'What is a change address?'],
  enterprise: ['#enterprise', 'What is an enterprise address?'],
  enterpriseInternal: ['#enterprise', 'What is an enterprise address?'],
};
const dateFmt = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

let view;
let poolInfo = { epoch: null, pools: [] };
let selected = decodeURIComponent(location.hash.slice(1)) || null;
let chain = 'external';
let hideUnused = false;

function toast(text) {
  const t = $('#toast');
  t.textContent = text;
  t.classList.add('show');
  setTimeout(() => t.classList.remove('show'), 2800);
}

/** The selected stake account, or the selected available one (`{ available: true, … }`). */
function current() {
  const listed = view.stakeAccounts.find((s) => s.rewardAddress === selected);
  if (listed) return listed;
  const offered = view.available.find((a) => a.rewardAddress === selected);
  if (offered) return { ...offered, available: true };
  return view.stakeAccounts[0] ?? (view.available[0] ? { ...view.available[0], available: true } : undefined);
}

/** The browser wallet to sign with: the one this wallet was linked with, or the only one there is. */
function signingWallet() {
  const wallets = discoverWallets(window.cardano);
  const wallet = wallets.find((w) => w.name === view.label) ?? wallets[0];
  if (!wallet) throw new Error('No Cardano wallet in this browser to sign with.');
  return wallet;
}

function copyButton(text, label = 'Copy') {
  const button = el('button', { type: 'button', className: 'copy', textContent: label });
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(text);
      toast('Copied.');
    } catch {
      toast('Could not copy.');
    }
  });
  return button;
}

function assetsText(row) {
  const parts = [];
  if (row.tokens) parts.push(`${row.tokens} token${row.tokens === 1 ? '' : 's'}`);
  if (row.nfts) parts.push(`${row.nfts} NFT${row.nfts === 1 ? '' : 's'}`);
  return parts.join(' · ') || '—';
}

function status(row) {
  if (!row.used) return el('span', { className: 'st unused', textContent: 'unused' });
  const funded = BigInt(row.lovelace) > 0n || row.tokens + row.nfts > 0;
  return funded ? el('span', { className: 'st used', textContent: 'used' }) : el('span', { className: 'st empty', textContent: 'used · empty' });
}

// --- the header, kinds and tabs ------------------------------------------------------

function renderHead() {
  document.title = `${view.name} · cardafin`;
  $('#wallet-name').textContent = view.name;
  $('#wallet-ic').replaceWith(Object.assign(walletBadge(view, 'wallet-mark'), { id: 'wallet-ic' }));
  const n = view.stakeAccounts.length;
  $('#wallet-meta').textContent = [
    kindName(view),
    `${n} account${n === 1 ? '' : 's'}`,
    view.available.length ? `${view.available.length} available` : null,
    provenanceText(view),
    view.advanced ? `${view.portfolio.utxoCount} UTxOs` : null,
    view.advanced && poolInfo.epoch ? `epoch ${poolInfo.epoch}` : null,
  ].filter(Boolean).join(' · ');
  $('#totals').replaceChildren(assets(view.portfolio, view.stakeAccounts));
  const watching = BigInt(view.watchingLovelace ?? 0);
  $('#watching-note').hidden = watching === 0n;
  $('#watching-note').textContent = `${formatAda(watching)} ADA of this is on watch-only accounts, not counted in your portfolio.`;
  renderKinds();

  const tabs = $('#tabs');
  const now = current();
  tabs.replaceChildren(
    ...view.stakeAccounts.map((s) => {
      const tab = el('button', { type: 'button', className: `tab${s.rewardAddress === now?.rewardAddress ? ' on' : ''}` },
        accountName(s),
        el('small', { textContent: s.stake.pool?.ticker ?? 'not staked' }),
        s.linked ? undefined : el('span', { className: 'watch', textContent: 'watch-only' }));
      tab.dataset.stake = s.rewardAddress;
      tab.addEventListener('click', () => select(s.rewardAddress));
      return tab;
    }),
    ...view.available.map((a) => {
      const tab = el('button', { type: 'button', className: `tab available${a.rewardAddress === now?.rewardAddress ? ' on' : ''}` }, accountName(a), el('small', { textContent: 'available' }));
      tab.dataset.stake = a.rewardAddress;
      tab.addEventListener('click', () => select(a.rewardAddress));
      return tab;
    }),
    (() => {
      const add = el('button', { type: 'button', className: 'tab add', textContent: 'Add accounts' });
      add.addEventListener('click', openAddAccount);
      return add;
    })(),
  );
}

function select(rewardAddress) {
  selected = rewardAddress;
  history.replaceState(null, '', `#${encodeURIComponent(selected)}`);
  render();
}

function renderKinds() {
  const box = $('#kinds');
  const own = el('input', { className: 'input', placeholder: 'Your own label', maxLength: 24, value: view.kind === 'custom' ? view.kindLabel ?? '' : '', hidden: view.kind !== 'custom' });
  const setKind = async (kind, label) => {
    try {
      await setWalletKind(view.id, kind, label);
      await load();
      toast(kind ? `Labelled “${kind === 'custom' ? label : KINDS[kind].name}”.` : 'Label removed.');
    } catch (error) {
      toast(messageOf(error));
    }
  };
  own.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && own.value.trim()) setKind('custom', own.value.trim());
  });
  own.addEventListener('change', () => { if (own.value.trim()) setKind('custom', own.value.trim()); });
  box.replaceChildren(
    el('span', { className: 'faint', style: 'font-size:13px;font-weight:600', textContent: 'Kind' }),
    ...Object.entries(KINDS).map(([kind, k]) => {
      const b = el('button', { type: 'button', className: view.kind === kind ? 'on' : '', textContent: kind === 'custom' && view.kind === 'custom' ? view.kindLabel ?? k.name : k.name });
      b.dataset.kind = kind;
      b.addEventListener('click', () => {
        if (kind === 'custom') {
          own.hidden = false;
          own.focus();
          return;
        }
        setKind(view.kind === kind ? null : kind);
      });
      return b;
    }),
    own,
  );
}

// --- addresses ---------------------------------------------------------------------

function trackWhy(account) {
  if (chain === 'external' || chain === 'internal') {
    return 'Found through the stake key at any index; this is how many are listed. 20 is what every wallet does.';
  }
  return `Looked up one by one: the first ${account.track[chain]}, then 20 past each used one.`;
}

function scanLine(account) {
  const d = account.discovery[chain];
  const bits = [];
  if (d.stopped === 'stake-key') {
    bits.push(el('span', {}, 'Found ', el('b', { textContent: 'through the stake key' }), ', at any index'));
  } else {
    bits.push(el('span', {}, 'Looked at ', el('b', { textContent: d.lookedAt ? `#0–#${d.lookedAt - 1}` : 'none' })));
  }
  bits.push(el('span', {}, 'Used: ', el('b', { textContent: String(d.usedCount) })));
  bits.push(el('span', {}, 'Furthest used: ', el('b', { textContent: d.lastUsed === null ? 'none' : `#${d.lastUsed}` })));
  return bits;
}

function renderTrack(account) {
  const n = account.track[chain];
  const presets = $('#presets');
  presets.replaceChildren(...account.discovery.presets.map((p) => {
    const b = el('button', { type: 'button', className: n === p ? 'on' : '', textContent: p === 20 ? '20 · auto' : String(p), title: p === 20 ? 'Automatic: 20, then on while used ones turn up — what every wallet does' : '' });
    b.dataset.preset = String(p);
    b.addEventListener('click', () => track(p));
    return b;
  }));
  $('#count').value = String(n);
  $('#count').max = String(account.discovery.trackMax);
  $('#track-max').textContent = String(account.discovery.trackMax);
  $('#track-why').textContent = trackWhy(account);
  const d = account.discovery[chain];
  const raise = $('#track-raise');
  raise.hidden = d.lastUsed === null || d.lastUsed < n;
  raise.textContent = raise.hidden ? '' : `Furthest used is #${d.lastUsed}: track ${d.lastUsed + 1} or more to list it.`;
}

async function track(n, target = chain) {
  const account = current();
  const value = Math.max(0, Math.min(account.discovery.trackMax, Math.round(Number(n) || 0)));
  try {
    await setTracking(account.rewardAddress, { ...account.track, [target]: value });
    chain = target;
    await load();
    toast(`Tracking ${value} ${CHAIN_NAMES[target].toLowerCase()} address${value === 1 ? '' : 'es'}.`);
  } catch (error) {
    toast(messageOf(error));
  }
}

function renderAddresses(account) {
  const keyed = account.hasAccountKey;
  $('#no-key').hidden = keyed;
  $('#chain-view').hidden = !keyed;
  $('#chains').hidden = !keyed;
  $('#addr-intro').textContent = keyed
    ? `${accountName(account)} · ${CHAIN_NAMES[chain]}: ${account.path}/${CHAIN_ROLE[chain]}/i${chain.startsWith('enterprise') ? ', no stake part' : ''}`
    : '';
  for (const b of $('#chains').children) b.classList.toggle('on', b.dataset.chain === chain);
  const help = CHAIN_HELP[chain];
  $('#chain-help').href = `/help${help[0]}`;
  $('#chain-help').textContent = help[1];
  if (!keyed) return;

  renderTrack(account);
  $('#hide-unused').textContent = hideUnused ? 'Show unused' : 'Hide unused';
  $('#scan').replaceChildren(...scanLine(account));
  const rows = account.addresses[chain].filter((r) => !hideUnused || r.used);
  const body = $('#rows');
  body.replaceChildren(...rows.map((r) => {
    const funded = BigInt(r.lovelace) > 0n;
    const tr = el('tr', { className: `${r.used ? '' : 'unused'}${funded ? ' funded' : ''}` },
      el('td', { textContent: String(r.index) }),
      el('td', { className: 'path', textContent: r.path }),
      el('td', { className: 'addr', title: r.address }, shortAddress(r.address, 16, 8), copyButton(r.address)),
      el('td', {}, status(r)),
      el('td', { className: 'amt', textContent: funded ? formatAda(r.lovelace) : r.used ? '0.00' : '—' }),
      el('td', { className: 'amt', textContent: assetsText(r) }));
    tr.dataset.index = String(r.index);
    return tr;
  }));
  if (rows.length === 0) {
    body.append(el('tr', {}, el('td', { colSpan: 6, className: 'faint', textContent: account.track[chain] === 0 ? 'Tracking none of these. Pick a number above.' : 'No used addresses in this range.' })));
  }
}

function renderFound(account) {
  const rows = account.elsewhere;
  $('#found-card').hidden = rows.length === 0;
  $('#found').replaceChildren(...rows.map((r) => {
    const known = r.chain !== null && r.index !== null;
    const label = known ? `${CHAIN_NAMES[r.chain]} #${r.index}` : 'Base address';
    const action = known
      ? (() => {
          const b = el('button', { type: 'button', className: 'btn btn-ghost btn-sm', textContent: `Track up to #${r.index}` });
          b.addEventListener('click', () => track(Math.max(account.track[r.chain], r.index + 1), r.chain));
          return b;
        })()
      : el('span', { className: 'faint', textContent: `path unknown (past #${account.discovery.trackMax - 1})` });
    const row = el('div', { className: 'found-row' },
      el('div', { className: 'what' }, el('b', { textContent: label }), el('small', { textContent: r.path ?? shortAddress(r.address, 20, 10) })),
      el('div', { className: 'amt' }, `${formatAda(r.lovelace)} ADA`, el('div', { className: 'faint', style: 'font-size:12px;font-weight:500', textContent: assetsText(r) })),
      action);
    row.dataset.found = known ? `${r.chain}/${r.index}` : r.address;
    return row;
  }));
}

// --- key details ---------------------------------------------------------------------------

/** Its history on chain: public, so it opens in the explorer. */
function explorerLink(rewardAddress) {
  return el('a', { className: 'copy', href: `/explorer?stake=${encodeURIComponent(rewardAddress)}`, textContent: 'History', title: 'Every transaction of this account, in the explorer' });
}

function kvRow(label, value, ...extra) {
  return el('div', {}, el('span', { textContent: label }), el('span', {}, value, ...extra));
}

function renderKey(account) {
  const k = account.key;
  const d = account.discovery;
  $('#access-tag').replaceWith(Object.assign(accessTag(account), { id: 'access-tag' }));
  const used = CHAINS.map((c) => `${CHAIN_NAMES[c].toLowerCase()} ${d[c].usedCount}`).join(' · ');
  const furthest = CHAINS.filter((c) => d[c].lastUsed !== null).map((c) => `${CHAIN_NAMES[c].toLowerCase()} #${d[c].lastUsed}`).join(' · ') || 'none';
  const plain = (text) => el('span', { className: 'plain', textContent: text });
  const came = `${sourceText(account)}${account.keyAddedAt ? ` · ${dateFmt.format(account.keyAddedAt)}` : ''}`;
  $('#key-kv').replaceChildren(...(k
    ? [
        kvRow('Account public key', shortAddress(k.bech32, 16, 6), copyButton(k.bech32)),
        kvRow('Also as', `hex · ${k.hex.length} characters`, copyButton(k.hex, 'Copy hex')),
        kvRow('Key fingerprint', k.fingerprint),
        kvRow('Path', k.path),
        kvRow('Stake key', `${k.stakeKeyPath} · hash ${k.stakeKeyHash.slice(0, 4)}…${k.stakeKeyHash.slice(-4)}`),
        kvRow('Stake address', shortAddress(account.rewardAddress, 14, 6), explorerLink(account.rewardAddress)),
        el('div', {}, el('span', { textContent: 'Registered' }), plain(account.stake.registered ? 'yes · 2 ADA deposit' : 'no')),
        el('div', {}, el('span', { textContent: 'Addresses used' }), plain(used)),
        el('div', {}, el('span', { textContent: 'Furthest used' }), plain(furthest)),
        el('div', {}, el('span', { textContent: 'Came from' }), plain(came)),
      ]
    : [
        kvRow('Stake address', shortAddress(account.rewardAddress, 14, 6), copyButton(account.rewardAddress), explorerLink(account.rewardAddress)),
        el('div', {}, el('span', { textContent: 'Account key' }), plain('not shared')),
        el('div', {}, el('span', { textContent: 'Came from' }), plain(came)),
      ]));
  $('#key-notes').replaceChildren(...(k
    ? [
        el('p', { className: 'priv', textContent: 'An account key reveals the whole account. Only you see it here; forget it any time.' }),
      ]
    : []));
  const actions = $('#key-actions');
  actions.replaceChildren();
  if (k) {
    const forget = el('button', { type: 'button', className: 'btn btn-quiet btn-sm', textContent: account.linked ? 'Forget this key' : 'Forget this key (removes the account)' });
    forget.addEventListener('click', async () => {
      try {
        const r = await forgetAccountKey(account.rewardAddress);
        toast(r.removed ? 'Key forgotten: the watch-only account is gone.' : 'Key forgotten: only the stake address is known now.');
        if (r.removed) selected = null;
        await load();
      } catch (error) {
        toast(messageOf(error));
      }
    });
    actions.append(forget);
  }
  if (!account.linked) {
    actions.prepend(proveButton(account));
    actions.append(el('p', { className: 'hint', textContent: 'Watch-only: not counted, cannot sign in. Switch your wallet to it, then prove it.' }));
  }
}

/** Prove a watched account is yours: the wallet, on that account, signs a link message. */
function proveButton(account) {
  const prove = el('button', { type: 'button', className: 'btn btn-primary btn-sm', textContent: 'Prove it\'s yours' });
  prove.addEventListener('click', async () => {
    try {
      await proveAccount(signingWallet(), account.rewardAddress);
      toast(`${accountName(account)} is proven yours.`);
      await load();
    } catch (error) {
      toast(messageOf(error));
    }
  });
  return prove;
}

// --- staking -------------------------------------------------------------------------

function poolLines(pool) {
  const sat = Math.min(pool.saturationPercent, 130);
  return el('div', { className: 'kv' },
    el('div', {}, el('span', { textContent: 'Margin · fixed cost' }), el('span', { textContent: `${pool.marginPercent}% · ${formatAda(pool.fixedCostLovelace)} ADA` })),
    el('div', {}, el('span', { textContent: 'Saturation' }), el('span', { textContent: `${pool.saturationPercent}%` })),
    el('div', { className: `sat${pool.saturationPercent > 100 ? ' over' : ''}` }, el('i', { style: `width:${(sat / 130) * 100}%` })),
    pool.saturationPercent > 100 ? el('p', { className: 'warnline', textContent: 'Oversaturated: rewards are cut. Consider moving.' }) : undefined,
    pool.retiringEpoch !== null ? el('p', { className: 'warnline', textContent: `Retiring in epoch ${pool.retiringEpoch}: move before then.` }) : undefined);
}

function renderStaking(account) {
  const { stake } = account;
  $('#stake-path').textContent = account.hasAccountKey ? `Stake key ${account.path}/2/0` : 'Stake key path unknown';
  $('#stake-state').textContent = stake.pool ? 'Delegated' : stake.registered ? 'Registered, not delegated' : 'Not registered';
  $('#stake-state').className = `tag ${stake.pool ? 'green' : ''}`;
  $('#stake-address').replaceChildren(shortAddress(account.rewardAddress, 16, 8), copyButton(account.rewardAddress));
  $('#rewards').textContent = `${formatAda(stake.rewardsLovelace)} ADA`;
  const box = $('#pool-box');
  box.replaceChildren(
    stake.pool
      ? el('div', { className: 'pool-main' },
          el('span', { className: 'pool-badge', textContent: stake.pool.ticker }),
          el('div', {}, el('b', { textContent: stake.pool.name }),
            el('div', { className: 'hint', textContent: stake.delegatedSinceEpoch !== null && poolInfo.epoch !== null && stake.delegatedSinceEpoch > poolInfo.epoch ? `From epoch ${stake.delegatedSinceEpoch}` : `Since epoch ${stake.delegatedSinceEpoch}` })))
      : el('div', { className: 'pool-main' }, el('span', { className: 'pool-badge none', textContent: '—' }), el('div', {}, el('b', { textContent: 'Not delegated' }), el('div', { className: 'hint', textContent: 'Earns no rewards yet.' }))),
    stake.pool ? poolLines(stake.pool) : undefined,
  );
  $('#stop-staking').hidden = !stake.pool;
}

async function delegate(poolId, account = current(), errorEl = $('#pool-error'), onDone = () => { $('#pool-picker').hidden = true; }) {
  errorEl.textContent = '';
  try {
    await delegateTo(signingWallet(), account.rewardAddress, poolId);
    onDone();
    toast(poolId ? 'Delegation changed. It takes effect in two epochs.' : 'Stopped delegating.');
    await load();
  } catch (error) {
    errorEl.textContent = messageOf(error);
  }
}

/** The pools, each with a Choose button for `account`, into `container`. */
async function poolRows(account, container, errorEl, onDone) {
  poolInfo = await listPools();
  container.replaceChildren(...poolInfo.pools.map((p) => {
    const isCurrent = account.stake.pool?.poolId === p.poolId;
    const retired = p.retiringEpoch !== null && p.retiringEpoch <= poolInfo.epoch;
    const choose = el('button', { type: 'button', className: 'btn btn-ghost btn-sm', textContent: isCurrent ? 'Current' : 'Choose', disabled: isCurrent || retired });
    choose.addEventListener('click', () => delegate(p.poolId, account, errorEl, onDone));
    const row = el('div', { className: `pool-row${isCurrent ? ' current' : ''}` },
      el('span', { className: 'pool-badge', textContent: p.ticker }),
      el('div', {}, el('b', { textContent: p.name }),
        el('div', { className: 'stats', textContent: `${p.marginPercent}% margin · ${formatAda(p.fixedCostLovelace)} ADA fixed · ${p.saturationPercent}% saturated` }),
        p.saturationPercent > 100 ? el('div', { className: 'warnline', textContent: 'Oversaturated' }) : undefined,
        p.retiringEpoch !== null ? el('div', { className: 'warnline', textContent: retired ? 'Retired' : `Retiring in epoch ${p.retiringEpoch}` }) : undefined),
      choose);
    row.dataset.pool = p.ticker;
    return row;
  }));
}

async function openPools() {
  const picker = $('#pool-picker');
  picker.hidden = !picker.hidden;
  if (picker.hidden) return;
  await poolRows(current(), $('#pools'), $('#pool-error'), () => { $('#pool-picker').hidden = true; });
}

// --- adding accounts, sharing a key, moving, removing --------------------------------------

function openAddAccount() {
  const panel = $('#add-account');
  panel.hidden = !panel.hidden;
  if (panel.hidden) return;
  $('#add-error').textContent = '';
  const list = $('#add-list');
  const wallets = discoverWallets(window.cardano);
  list.replaceChildren(...wallets.map((w) => {
    const b = el('button', { type: 'button', className: 'wallet-btn' },
      typeof w.icon === 'string' && w.icon.startsWith('data:image/') ? el('img', { src: w.icon, alt: '' }) : el('span', { className: 'wallet-icon', textContent: w.name.charAt(0) }),
      el('span', { textContent: w.name }), el('span', { className: 'go', textContent: 'Connect' }));
    b.addEventListener('click', async () => {
      $('#add-error').textContent = '';
      const before = new Set([...view.stakeAccounts, ...view.available].map((s) => s.rewardAddress));
      b.disabled = true;
      try {
        const r = await attachWallet(w);
        $('#add-account').hidden = true;
        if (r.wallet.id !== view.id) {
          // Nothing it shared is on this wallet: it is another wallet, and stays one.
          location.assign(`/wallet?id=${encodeURIComponent(r.wallet.id)}`);
          return;
        }
        const added = [...r.wallet.stakeAccounts, ...r.wallet.available].filter((s) => !before.has(s.rewardAddress));
        toast(added.length ? `Added: ${added.map(accountName).join(', ')}.` : 'Nothing new: every account it shared is here already.');
        if (added[0]) selected = added[0].rewardAddress;
        await load();
      } catch (error) {
        $('#add-error').textContent = messageOf(error);
      } finally {
        b.disabled = false;
      }
    });
    return b;
  }));
  if (!wallets.length) list.append(el('p', { className: 'hint', textContent: 'No Cardano wallet in this browser.' }));
}

$('#share-key').addEventListener('click', async () => {
  $('#share-error').textContent = '';
  const account = current();
  try {
    const linked = view.stakeAccounts.find((s) => s.linked);
    if (!linked) throw new Error('No proven account in this wallet to share from. Paste the key instead.');
    const r = await refreshFromWallet(signingWallet(), { rewardAddress: linked.rewardAddress });
    const got = r.wallet.stakeAccounts.find((s) => s.rewardAddress === account.rewardAddress);
    toast(got?.hasAccountKey ? 'Account key shared.' : 'The wallet did not share this account’s key.');
    await load();
  } catch (error) {
    $('#share-error').textContent = messageOf(error);
  }
});
$('#paste-instead').addEventListener('click', () => {
  $('#paste-own').hidden = false;
  $('#own-key').focus();
});
$('#paste-own').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#share-error').textContent = '';
  const account = current();
  try {
    const r = await pasteAccountKey($('#own-key').value, Number.isInteger(account.accountIndex) ? { accountIndex: account.accountIndex } : {});
    $('#own-key').value = '';
    if (r.rewardAddress !== account.rewardAddress) {
      toast('That key is for another account: added on its own, watch-only.');
    } else toast('Account key added.');
    await load();
  } catch (error) {
    $('#share-error').textContent = messageOf(error);
  }
});

$('#activate').addEventListener('click', async () => {
  const a = current();
  try {
    await activateAccount(a.rewardAddress);
    toast(`${accountName(a)} added.`);
    await load();
  } catch (error) {
    toast(messageOf(error));
  }
});

$('#remove').addEventListener('click', () => {
  const box = $('#remove-box');
  const account = current();
  const yes = el('button', { type: 'button', className: 'btn btn-danger btn-sm', textContent: 'Yes, remove it' });
  const no = el('button', { type: 'button', className: 'btn btn-quiet btn-sm', textContent: 'Keep it' });
  box.replaceChildren(el('span', { className: 'confirm', textContent: account.linked ? 'It stops signing you in. Remove it? ' : 'Remove it? ' }), yes, no);
  no.addEventListener('click', () => box.replaceChildren($('#remove')));
  yes.addEventListener('click', async () => {
    try {
      await removeStakeAccount(account.rewardAddress, { linked: Boolean(account.linked) });
      if (view.stakeAccounts.length + view.available.length === 1) {
        location.assign('/wallets');
        return;
      }
      selected = null;
      toast('Account removed.');
      await load();
    } catch (error) {
      toast(messageOf(error));
    }
    box.replaceChildren($('#remove') ?? el('span'));
  });
});

// --- wiring --------------------------------------------------------------------------

for (const b of $('#chains').children) {
  b.addEventListener('click', () => {
    chain = b.dataset.chain;
    render();
  });
}
$('#apply-count').addEventListener('click', () => track($('#count').value));
$('#count').addEventListener('keydown', (e) => { if (e.key === 'Enter') track($('#count').value); });
$('#hide-unused').addEventListener('click', () => {
  hideUnused = !hideUnused;
  render();
});
$('#change-pool').addEventListener('click', openPools);
$('#stop-staking').addEventListener('click', () => delegate(null));
$('#rename').addEventListener('click', () => {
  $('#rename-form').hidden = false;
  $('#rename').hidden = true;
  $('#rename-input').value = view.name;
  $('#rename-input').focus();
});
$('#rename-cancel').addEventListener('click', () => {
  $('#rename-form').hidden = true;
  $('#rename').hidden = false;
});
$('#rename-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await renameWallet(view.id, $('#rename-input').value);
    $('#rename-form').hidden = true;
    $('#rename').hidden = false;
    await load();
  } catch (error) {
    toast(messageOf(error));
  }
});

// --- simple mode ----------------------------------------------------------------------

/** Show this wallet simply, or with every path, number, key and menu. Remembered for the wallet. */
function applyMode() {
  const advanced = view.advanced === true;
  $('#advanced').checked = advanced;
  for (const node of document.querySelectorAll('[data-advanced]')) node.hidden = !advanced;
  $('#simple-view').hidden = advanced;
  if (!advanced) {
    $('#account-view').hidden = true;
    $('#available-view').hidden = true;
    $('#watching-note').hidden = true;
  }
}

$('#advanced').addEventListener('change', async (e) => {
  view.advanced = e.target.checked;
  render();
  try {
    await setWalletMode(view.id, view.advanced);
  } catch (error) {
    toast(messageOf(error));
  }
});

/** Switch to Advanced on one account — for what only Advanced shows. */
async function details(account) {
  selected = account.rewardAddress;
  history.replaceState(null, '', `#${encodeURIComponent(selected)}`);
  view.advanced = true;
  render();
  window.scrollTo({ top: 0, behavior: 'smooth' });
  await setWalletMode(view.id, true).catch(() => {});
}

let simplePicker = null;

function simpleAccountCard(a) {
  const staked = a.stake.pool;
  const pick = el('button', { type: 'button', className: 'btn btn-ghost btn-sm', textContent: staked ? 'Change pool' : 'Choose a pool' });
  const pools = el('div', { className: 'pools', hidden: simplePicker !== a.rewardAddress });
  const error = el('p', { className: 'error-text', role: 'alert' });
  pick.addEventListener('click', async () => {
    simplePicker = simplePicker === a.rewardAddress ? null : a.rewardAddress;
    pools.hidden = simplePicker !== a.rewardAddress;
    if (!pools.hidden) await poolRows(a, pools, error, () => { simplePicker = null; });
  });
  const more = el('button', { type: 'button', className: 'btn btn-quiet btn-sm', textContent: 'Details' });
  more.addEventListener('click', () => details(a));
  const n = assetCount(a.portfolio);
  const card = el('div', { className: `s-acct${a.linked ? '' : ' watched'}` },
    el('div', { className: 'top' },
      el('b', { textContent: accountName(a) }), accessTag(a),
      el('span', { className: 'count', textContent: `${n} asset${n === 1 ? '' : 's'}` })),
    el('div', { className: 'line' },
      staked ? el('span', {}, 'Stake pool ', el('b', { textContent: `${staked.ticker} · ${staked.name}` })) : el('span', { textContent: 'Not staked' }),
      BigInt(a.stake.rewardsLovelace) > 0n ? el('span', {}, 'Rewards ', el('b', { textContent: `${formatAda(a.stake.rewardsLovelace)} ADA` })) : undefined,
      staked && staked.saturationPercent > 100 ? el('span', { className: 'warnline', textContent: 'Pool oversaturated' }) : undefined,
      a.hasAccountKey ? undefined : el('span', { className: 'warnline', textContent: 'Only its stake address is known' })),
    a.inbox ? inboxLine(a) : undefined,
    tidyHint(a),
    el('div', { className: 'acts' }, a.linked ? undefined : proveButton(a), a.inbox ? undefined : pick, more),
    error,
    pools);
  card.dataset.account = a.accountIndex === null ? '' : String(a.accountIndex);
  card.dataset.stake = a.rewardAddress;
  return card;
}

function inboxLine(a) {
  const target = recv?.payFrom ? view.stakeAccounts.find((s) => s.rewardAddress === recv.payFrom.rewardAddress) ?? { rewardAddress: recv.payFrom.rewardAddress, accountIndex: recv.payFrom.accountIndex } : null;
  const move = el('button', { type: 'button', className: 'btn btn-ghost btn-sm', textContent: target ? `Move to ${accountName(target)}` : 'Move', disabled: !target || BigInt(a.portfolio.lovelace) === 0n });
  move.addEventListener('click', () => moveAll(a, target));
  return el('div', { className: 'inboxline' },
    el('span', { textContent: `Your inbox · ${a.inbox.handedOut} of ${a.inbox.size} one-time addresses used` }),
    el('span', { className: 'minibar' }, el('i', { style: `width:${Math.round((100 * a.inbox.handedOut) / a.inbox.size)}%` })),
    move);
}

/** Many coins on many addresses: offer to move it all to an unused account, from address #0. */
function tidyHint(a) {
  const used = ['external', 'internal', 'enterprise', 'enterpriseInternal'].reduce((n, c) => n + (a.discovery[c]?.usedCount ?? 0), 0);
  if (a.inbox || (a.portfolio.utxoCount < 30 && used < 50)) return undefined;
  const target = view.available[0];
  const box = el('div', { className: 'tidy' }, el('span', {}, el('b', { textContent: 'Grown big: ' }), `${a.portfolio.utxoCount} coins on ${used} addresses. Tidy up moves it all to ${target ? accountName(target) : 'an unused account'}.`));
  if (target) {
    const go = el('button', { type: 'button', className: 'btn btn-ghost btn-sm', textContent: `Tidy up into ${accountName(target)}` });
    go.addEventListener('click', () => moveAll(a, target));
    box.append(el('div', {}, go));
  } else box.append(el('span', { className: 'hint', textContent: 'Connect your wallet again to get an unused account.' }));
  return box;
}

function simpleAvailableCard(a) {
  const add = el('button', { type: 'button', className: 'btn btn-ghost btn-sm', textContent: 'Add it' });
  add.addEventListener('click', async () => {
    try {
      await activateAccount(a.rewardAddress);
      toast(`${accountName(a)} added.`);
      await load();
    } catch (error) {
      toast(messageOf(error));
    }
  });
  const card = el('div', { className: 's-acct available' },
    el('div', { className: 'top' }, el('b', { textContent: accountName(a) }), el('span', { className: 'tag', textContent: 'Available' })),
    el('div', { className: 'line', textContent: 'Unused so far.' }),
    el('div', { className: 'acts' }, add));
  card.dataset.available = a.accountIndex === null ? '' : String(a.accountIndex);
  return card;
}

let recv = null;

$('#s-receive-btn').addEventListener('click', async () => {
  $('#s-receive').hidden = !$('#s-receive').hidden;
  if ($('#s-receive').hidden) return;
  const mine = view.stakeAccounts.filter((a) => !a.inbox).map((a) => a.rewardAddress);
  await renderReceive($('#s-receive-body'), { only: mine, balances: new Map(view.stakeAccounts.map((a) => [a.rewardAddress, a.portfolio.lovelace])) });
});

/** Move everything in `from` to `to` (the inbox drain, the tidy-up): one signature per batch. */
async function moveAll(from, to) {
  try {
    const q = await quoteMove(from.rewardAddress, to.rewardAddress);
    await signAndSubmit(signingWallet(), q);
    toast(`Moved ${formatAda(q.summary.moves.lovelace ?? 0)} ADA to ${accountName(to)}${q.summary.remaining ? ` — ${q.summary.remaining} more coins: move again` : ''}.`);
    await load();
  } catch (error) {
    toast(messageOf(error));
  }
}

$('#s-add-btn').addEventListener('click', openAddAccount);


/** The assets table for this wallet: held in which accounts, and Send from the one that holds it. */
function assets(portfolio, accounts) {
  const has = (a, unit) => (unit === 'lovelace' ? BigInt(a.portfolio.lovelace) > 0n : unit === 'nfts' ? a.portfolio.nfts.length > 0 : a.portfolio.tokens.some((t) => t.unit === unit));
  return assetTable(portfolio, {
    heldIn: accounts.length > 1 ? (unit) => accounts.filter((a) => has(a, unit)).map(accountName) : null,
    action: (unit, kind) => {
      if (kind === 'nft') return undefined;
      const from = accounts.find((a) => a.hasAccountKey && !a.inbox && a.linked && has(a, unit)) ?? accounts.find((a) => has(a, unit));
      return el('a', { className: 'act-link', href: `/send?unit=${encodeURIComponent(unit)}${from ? `&from=${encodeURIComponent(from.rewardAddress)}` : ''}`, textContent: 'Send' });
    },
    empty: 'Nothing on accounts proven yours yet.',
  });
}

function renderSimple() {
  const proven = view.proven;
  const watching = BigInt(view.watchingLovelace ?? 0);
  $('#s-watching').hidden = watching === 0n;
  $('#s-watching').textContent = `Also watching ${formatAda(watching)} ADA on watch-only accounts, not counted above.`;

  const listed = view.stakeAccounts;
  const staked = listed.filter((a) => a.stake.pool);
  const rewards = listed.reduce((n, a) => n + BigInt(a.stake.rewardsLovelace), 0n);
  const tickers = [...new Set(staked.map((a) => a.stake.pool.ticker))];
  $('#s-stake').replaceChildren(
    el('b', { textContent: staked.length ? `Staked with ${tickers.join(', ')}` : 'Not staked yet' }),
    el('span', { textContent: staked.length ? `${staked.length} of ${listed.length} account${listed.length === 1 ? '' : 's'} · ${formatAda(rewards)} ADA rewards so far` : 'Choose a pool on an account below.' }));

  const found = listed.flatMap((a) => (a.linked ? a.elsewhere : []));
  const foundAda = found.reduce((n, r) => n + BigInt(r.lovelace), 0n);
  $('#s-found').hidden = foundAda === 0n;
  $('#s-found-text').replaceChildren(
    el('b', { textContent: `Found ${formatAda(foundAda)} ADA further down this wallet. ` }),
    'It is counted. ',
    el('a', { className: 'help-link', href: '/help#twenty', textContent: 'Why wallets miss it' }));

  const payer = listed.find((a) => a.linked && a.hasAccountKey && !a.inbox) ?? listed.find((a) => a.hasAccountKey && !a.inbox);
  $('#s-send-btn').href = payer ? `/send?from=${encodeURIComponent(payer.rewardAddress)}` : '/send';
  $('#s-accounts').replaceChildren(...listed.map(simpleAccountCard), ...view.available.map(simpleAvailableCard));
  $('#s-totals').replaceChildren(assets(proven, listed.filter((a) => a.linked)));
}

function render() {
  renderHead();
  applyMode();
  if (!view.advanced) {
    renderSimple();
    return;
  }
  const account = current();
  if (!account) return;
  selected = account.rewardAddress;
  const offered = account.available === true;
  $('#available-view').hidden = !offered;
  $('#account-view').hidden = offered;
  if (offered) {
    $('#available-title').textContent = `${accountName(account)} · available`;
    $('#available-stake').replaceChildren(shortAddress(account.rewardAddress, 16, 8), copyButton(account.rewardAddress));
    return;
  }
  renderAddresses(account);
  renderFound(account);
  renderStaking(account);
  renderKey(account);
  $('#remove-text').textContent = account.linked
    ? 'It stops signing you in. Nothing on chain changes.'
    : 'Nothing on chain changes.';
  $('#account-totals').replaceChildren(assetTable(account.portfolio, { empty: 'Nothing yet.' }));
}

async function load() {
  try {
    [view, poolInfo, recv] = await Promise.all([walletView(id), listPools().catch(() => poolInfo), receiving().catch(() => null)]);
  } catch (error) {
    if (error?.status === 401) location.replace('/signin');
    else {
      $('#main').hidden = false;
      $('#main').replaceChildren(el('a', { className: 'crumb', href: '/wallets', textContent: '← Wallets' }), el('p', { className: 'notice warn', textContent: messageOf(error) }));
    }
    return;
  }
  render();
  $('#main').hidden = false;
}

await load();
showSignedIn();
