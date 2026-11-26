// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The approval window. The background opens one per request and treats
// closing it as "reject". The request's details come from the background,
// never from the page that asked, so what is shown is what will be signed.

import { addWalletPanel, approval, networkName, wallet } from './common.js';

const $ = (selector) => document.querySelector(selector);
const id = new URLSearchParams(location.search).get('id');

// Keeps the background worker alive while this window is open.
chrome.runtime.connect({ name: 'approval' });

async function decide(approved, extra = {}) {
  for (const button of document.querySelectorAll('.actions button')) button.disabled = true;
  try {
    await approval(approved ? 'approve' : 'reject', id, extra);
  } finally {
    window.close();
  }
}

const accountNames = (indices) => indices.map((i) => `Account ${i}`).join(', ');

function showNetwork(status) {
  const badge = $('#network-badge');
  badge.textContent = networkName(status.networkId).toUpperCase();
  badge.classList.toggle('mainnet', status.networkId === 1);
}

function showConnect(request, status) {
  $('#connect').hidden = false;
  $('#connect-origin').textContent = request.origin;
  const approve = $('#connect-approve');
  const ready = (s) => {
    showNetwork(s);
    $('#connect-setup').hidden = s.hasKey;
    $('#connect-account').hidden = !s.hasKey;
    $('#connect-address').textContent = s.rewardAddress ?? '';
    $('#connect-as').textContent = s.walletName
      ? `As ${s.walletName}${s.walletKind === 'hd' ? `, account ${s.accountIndex}` : ''}`
      : 'As';
    approve.disabled = !s.hasKey;
  };
  if (!status.hasKey) addWalletPanel($('#connect-setup'), ready);
  ready(status);
  $('#connect-keys').hidden = !request.shareKeys;
  $('#connect-keys-list').textContent = request.accounts?.length ? `(${accountNames(request.accounts)})` : '';
  approve.addEventListener('click', () => decide(true, { shareKeys: Boolean(request.shareKeys) && $('#connect-keys-check').checked }));
  $('#connect-reject').addEventListener('click', () => decide(false));
}

function showAccountKeys(request, status) {
  showNetwork(status);
  $('#account-keys').hidden = false;
  $('#keys-origin').textContent = request.origin;
  $('#keys-wallet').textContent = request.walletName ?? 'this wallet';
  $('#keys-list').replaceChildren(...request.accounts.map((a) => {
    const li = document.createElement('li');
    const b = document.createElement('b');
    b.textContent = `Account ${a.index}`;
    const code = document.createElement('code');
    code.textContent = a.next ? 'the next account — not used yet' : a.rewardAddress;
    li.append(b, code);
    return li;
  }));
  $('#keys-approve').addEventListener('click', () => decide(true));
  $('#keys-reject').addEventListener('click', () => decide(false));
}

function showAccountKey(request, status) {
  showNetwork(status);
  $('#account-key').hidden = false;
  $('#key-origin').textContent = request.origin;
  $('#key-account').textContent = `${status.walletName ?? 'This wallet'} · account ${request.accountIndex} · ${request.accountPath}`;
  $('#key-stake').textContent = request.rewardAddress;
  $('#key-approve').addEventListener('click', () => decide(true));
  $('#key-reject').addEventListener('click', () => decide(false));
}

const ada = (lovelace) => `${(Number(BigInt(lovelace)) / 1e6).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 6 })} ₳`;

function showSignTx(request, status) {
  showNetwork(status);
  $('#sign-tx').hidden = false;
  $('#tx-origin').textContent = request.origin;
  $('#tx-wallet').textContent = request.walletName ?? 'this wallet';
  $('#tx-outputs').replaceChildren(...request.outputs.map((o) => {
    const li = document.createElement('li');
    li.className = o.yours ? 'yours' : 'theirs';
    const who = document.createElement('span');
    who.className = 'who';
    who.textContent = o.yours ? `Back to you${o.accountIndex !== null ? ` · account ${o.accountIndex}` : ''}` : 'To';
    const addr = document.createElement('code');
    addr.textContent = `${o.address.slice(0, 20)}…${o.address.slice(-8)}`;
    const what = document.createElement('b');
    what.textContent = [ada(o.lovelace), ...o.tokens.map((t) => `${t.quantity} ${t.name}`)].join(' + ');
    li.append(who, addr, what);
    return li;
  }));
  const mint = request.mint ?? [];
  $('#tx-mint-field').hidden = mint.length === 0;
  $('#tx-mint').replaceChildren(...mint.map((m) => {
    const li = document.createElement('li');
    const q = BigInt(m.quantity);
    li.className = q > 0n ? 'yours' : 'theirs';
    const who = document.createElement('span');
    who.className = 'who';
    who.textContent = q > 0n ? 'Mint' : 'Burn';
    const what = document.createElement('b');
    what.textContent = `${(q < 0n ? -q : q).toString()} ${m.name}`;
    const policy = document.createElement('code');
    policy.textContent = `policy ${m.policy.slice(0, 12)}…`;
    li.append(who, policy, what);
    return li;
  }));
  $('#tx-fee').textContent = ada(request.fee);
  $('#tx-keys').textContent = `${request.keys} key${request.keys === 1 ? '' : 's'}${request.accounts.some((a) => a !== null) ? ` · account ${request.accounts.filter((a) => a !== null).join(', ')}` : ''}`;
  $('#tx-approve').addEventListener('click', () => decide(true));
  $('#tx-reject').addEventListener('click', () => decide(false));
}

function showSign(request, status) {
  showNetwork(status);
  $('#sign').hidden = false;
  $('#sign-origin').textContent = request.origin;
  $('#sign-message').textContent = request.payload.kind === 'text'
    ? request.payload.text
    : `(not text — raw bytes in hex)\n${request.payload.text}`;
  $('#sign-address-label').textContent = {
    stake: 'With your stake address',
    payment: 'With your payment address',
    enterprise: 'With your enterprise address',
  }[request.addressKind] ?? 'With';
  $('#sign-address').textContent = request.address;
  $('#sign-path-field').hidden = !request.keyPath;
  $('#sign-path').textContent = request.keyPath ?? '';
  $('#sign-approve').addEventListener('click', () => decide(true));
  $('#sign-reject').addEventListener('click', () => decide(false));
}

try {
  const [request, status] = await Promise.all([approval('get', id), wallet('status')]);
  if (request.kind === 'connect') showConnect(request, status);
  else if (request.kind === 'account-key') showAccountKey(request, status);
  else if (request.kind === 'account-keys') showAccountKeys(request, status);
  else if (request.kind === 'sign-tx') showSignTx(request, status);
  else showSign(request, status);
} catch {
  $('#gone').hidden = false;
}
