// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Your own tokens: make a token or an NFT, mint more, burn some — each a
// transaction cardafin builds and your wallet signs.

import { api, messageOf } from './api.mjs';
import * as auth from './auth.mjs';
import { el } from './holdings.mjs';
import { showSignedIn } from './nav.mjs';
import { discoverWallets } from './wallet.mjs';
import { browserSigners, signElsewhere, signState, signStatusLine } from './signer.mjs';

// --- pure helpers (tested in tokens.test.mjs) ----------------------------------------------

/** The mint request the form describes, or { error }. */
export function mintRequest(form, toSmallest = auth.toSmallest) {
  const kind = form.kind === 'nft' ? 'nft' : 'token';
  const name = String(kind === 'nft' ? form.nftName : form.name).trim();
  if (!name) return { error: 'Give it a name.' };
  if (!/^[\x20-\x7e]{1,32}$/.test(name)) return { error: 'A name is up to 32 plain characters: letters, digits, spaces and punctuation.' };
  if (!form.payFrom) return { error: 'Choose the account to pay from.' };
  const body = { payFrom: form.payFrom, kind, name };
  const description = String(form.description ?? '').trim();
  if (description) body.description = description;
  if (kind === 'nft') {
    body.quantity = '1';
    const image = String(form.image ?? '').trim();
    if (image) body.image = image;
    body.policy = { lockAfter: null };
    return { body };
  }
  const decimals = Number(form.decimals ?? 0);
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 12) return { error: 'Decimals is a whole number from 0 to 12.' };
  const quantity = toSmallest(form.amount, decimals);
  if (quantity === null || BigInt(quantity) <= 0n) return { error: decimals ? `Enter an amount, with at most ${decimals} decimal${decimals === 1 ? '' : 's'}.` : 'Enter a whole number of tokens.' };
  body.quantity = quantity;
  body.decimals = decimals;
  const ticker = String(form.ticker ?? '').trim().toUpperCase();
  if (ticker) {
    if (!/^[A-Z0-9]{1,9}$/.test(ticker)) return { error: 'A ticker is up to 9 letters or digits.' };
    body.ticker = ticker;
  }
  if (form.lock === 'fixed') {
    const at = Date.parse(form.lockAt ?? '');
    if (!Number.isFinite(at)) return { error: 'Choose when the supply locks.' };
    if (at < (form.now ?? Date.now()) + 10 * 60 * 1000) return { error: 'The lock is at least 10 minutes from now.' };
    body.policy = { lockAfter: at };
  } else body.policy = { lockAfter: null };
  return { body };
}

/** "Open", "Fixed after 21 Nov 2026, 14:00", "Locked". */
export function policyText(token, now = Date.now()) {
  if (token.lockedAfter === null) return 'Open: you can mint more and burn';
  const when = new Date(token.lockedAfter).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  return token.open && token.lockedAfter > now ? `Fixed after ${when}` : `Locked since ${when}: supply fixed for good`;
}

// --- the page ----------------------------------------------------------------------------

const doc = globalThis.document;
const $ = (s) => doc.querySelector(s);
let kind = 'token';
let accounts = [];
let quote = null;
let signers = [];

function toast(text) {
  const t = $('#toast');
  t.textContent = text;
  t.classList.add('show');
  setTimeout(() => t.classList.remove('show'), 2600);
}

function walletFor(rewardAddress) {
  const a = accounts.find((x) => x.rewardAddress === rewardAddress);
  const st = a ? signState(a, signers) : null;
  if (st?.signer) return st.signer.wallet;
  const wallets = discoverWallets(globalThis.window?.cardano);
  const wallet = wallets.find((w) => w.name === a?.walletLabel) ?? wallets[0];
  if (!wallet) throw new Error('No Cardano wallet in this browser to sign with.');
  return wallet;
}

/** Ask for a quote; an account cardafin has no key for needs an address from its wallet first. */
async function ask(path, body) {
  try {
    return await api(path, { method: 'POST', body });
  } catch (error) {
    if (error?.details?.reason !== 'need-change-address') throw error;
    return api(path, { method: 'POST', body: { ...body, changeAddress: await auth.walletAddressOf(walletFor(body.payFrom)) } });
  }
}

function setKind(next) {
  kind = next;
  for (const b of doc.querySelectorAll('#kind-tabs button')) b.classList.toggle('on', b.dataset.kind === kind);
  for (const n of doc.querySelectorAll('[data-token]')) n.hidden = kind !== 'token';
  for (const n of doc.querySelectorAll('[data-nft]')) n.hidden = kind !== 'nft';
  $('#form-error').textContent = '';
}

function showForm() {
  quote = null;
  $('#form').hidden = false;
  $('#review').hidden = true;
  $('#done').hidden = true;
}

function picture(summary, image) {
  if (image && /^data:image\//.test(image)) return el('img', { src: image, alt: '' });
  return (summary.ticker ?? summary.name).slice(0, summary.kind === 'nft' ? 1 : 3).toUpperCase();
}

function showReview(q, image) {
  const s = q.summary;
  $('#form').hidden = true;
  $('#review').hidden = false;
  $('#sign-error').textContent = '';
  $('#r-pic').replaceChildren(picture(s, image));
  $('#r-pic').classList.toggle('nft', s.kind === 'nft');
  $('#r-title').textContent = s.kind === 'nft' ? s.name : `${auth.formatQuantity(s.quantity, s.decimals)} ${s.ticker ?? s.name}`;
  $('#r-sub').textContent = s.kind === 'nft' ? 'One NFT, one of a kind' : `${s.name}${s.ticker ? ` · ${s.ticker}` : ''} · ${s.decimals} decimal${s.decimals === 1 ? '' : 's'}`;
  const line = (a, b) => el('div', {}, el('span', { textContent: a }), el('span', { textContent: b }));
  $('#r-lines').replaceChildren(
    line('Network fee', `${auth.formatAda(s.fee)} ₳`),
    line('ADA held with it', `${auth.formatAda(s.minAda)} ₳, stays yours`),
    line('Policy', s.lockedAfter ? `Fixed after ${new Date(s.lockedAfter).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}` : 'Open'),
    line('Policy id', `${s.policyId.slice(0, 20)}…`),
    line('Fingerprint', s.fingerprint),
  );
  $('#r-elsewhere').replaceChildren(signElsewhere({
    txHex: q.txHex,
    submit: (hex) => auth.submitSigned(q.id, hex, '/v1/assets/submit'),
    onDone: (result) => finished(q, result),
  }));
  $('#r-note').textContent = s.newPolicy
    ? 'A new policy: only this wallet can ever mint or burn under it.'
    : 'Under your existing policy.';
}

async function finished(q, result) {
  const s = q.summary;
  showDone(s.kind === 'nft' ? 'Your NFT exists' : 'Your token exists', s.kind === 'nft' ? `${s.name} is in your account.` : `${auth.formatQuantity(s.quantity, s.decimals)} ${s.ticker ?? s.name} are in your account.`, result);
  await renderMine();
}

function renderSignStatus() {
  const a = accounts.find((x) => x.rewardAddress === $('#from').value);
  $('#sign-status').replaceChildren(...(a ? [signStatusLine(a, signers, refreshSigners)] : []));
  for (const o of $('#from').options) {
    const x = accounts.find((y) => y.rewardAddress === o.value);
    if (x) o.textContent = `${x.label}${signState(x, signers).state === 'now' ? ' · can sign now' : ''}`;
  }
}

async function refreshSigners() {
  signers = await browserSigners();
  renderSignStatus();
}

function showDone(title, text, result) {
  $('#form').hidden = true;
  $('#review').hidden = true;
  $('#done').hidden = false;
  $('#done-title').textContent = title;
  $('#done-text').textContent = text;
  $('#done-tx').textContent = `Transaction ${result.txHash}`;
  $('#done-explorer').href = `/explorer?asset=${encodeURIComponent(result.unit)}`;
}

async function sign(q, payFrom) {
  return auth.signAndSubmit(walletFor(payFrom), q, '/v1/assets/submit');
}

async function renderMine() {
  const root = $('#mine');
  let tokens = [];
  try {
    ({ tokens } = await api('/v1/assets/mine'));
  } catch (error) {
    root.replaceChildren(el('p', { className: 'error-text', textContent: messageOf(error) }));
    return;
  }
  if (!tokens.length) {
    root.replaceChildren(el('p', { className: 'empty', textContent: 'None yet.' }));
    return;
  }
  const th = (text, className = '') => el('th', { className, textContent: text });
  root.replaceChildren(el('div', { className: 'table-box' }, el('table', { className: 'data' },
    el('thead', {}, el('tr', {}, th('Token'), th('Supply', 'r'), th('Policy'), th(''))),
    el('tbody', {}, ...tokens.slice().reverse().map(tokenRow)))));
}

function tokenRow(t) {
  const amountInput = el('input', { className: 'input', inputMode: 'decimal', placeholder: t.kind === 'nft' ? '1' : 'Amount', ariaLabel: `Amount of ${t.ticker ?? t.name}` });
  const status = el('span', { className: 'status' });
  const act = (label, path, extra) => {
    const b = el('button', { type: 'button', className: label === 'Burn' ? 'btn btn-danger btn-sm' : 'btn btn-ghost btn-sm', textContent: label });
    b.addEventListener('click', async () => {
      status.textContent = '';
      const quantity = t.kind === 'nft' ? '1' : auth.toSmallest(amountInput.value, t.decimals);
      if (!quantity || BigInt(quantity) <= 0n) {
        status.textContent = 'Enter an amount first.';
        return;
      }
      b.disabled = true;
      try {
        const q = await ask(path, { ...extra, quantity, payFrom: t.payFrom });
        status.textContent = 'Check your wallet…';
        await sign(q, t.payFrom);
        toast(label === 'Burn' ? 'Burned.' : 'Minted.');
        await renderMine();
      } catch (error) {
        status.textContent = messageOf(error);
      } finally {
        b.disabled = false;
      }
    });
    return b;
  };
  const canAct = t.open;
  return el('tr', {},
    el('td', {}, el('div', { className: 'tok-name' },
      el('span', { className: `asset-mark${t.kind === 'nft' ? ' nft' : ''}`, textContent: (t.ticker ?? t.name).slice(0, t.kind === 'nft' ? 1 : 3).toUpperCase() }),
      el('div', { style: 'min-width:0' },
        el('a', { className: 'link', style: 'font-weight:600;color:var(--blue)', href: `/explorer?asset=${encodeURIComponent(t.unit)}`, textContent: t.ticker ? `${t.name} · ${t.ticker}` : t.name }),
        el('small', { className: 'mono', title: t.unit, textContent: t.fingerprint })))),
    el('td', { className: 'r' }, el('b', { textContent: t.kind === 'nft' ? (BigInt(t.supply) > 0n ? '1 of 1' : 'burned') : auth.formatQuantity(t.supply, t.decimals) }), el('small', { textContent: `${t.mints} mint${t.mints === 1 ? '' : 's'}${t.burns ? ` · ${t.burns} burn${t.burns === 1 ? '' : 's'}` : ''}` })),
    el('td', { className: 'muted', style: 'font-size:14px;min-width:180px', textContent: policyText(t) }),
    el('td', {}, el('div', { className: 'tok-acts' },
      canAct && t.kind !== 'nft' ? amountInput : null,
      canAct && t.kind !== 'nft' ? act('Mint more', '/v1/assets/mint', { kind: 'token', name: t.name, policy: { id: t.policyId }, ...(t.ticker ? { ticker: t.ticker } : {}), decimals: t.decimals }) : null,
      canAct && BigInt(t.supply) > 0n ? act('Burn', '/v1/assets/burn', { unit: t.unit }) : null,
      status)));
}

async function page() {
  let overview;
  try {
    overview = await auth.myWallets();
  } catch (error) {
    if (error?.status === 401) {
      location.replace('/signin');
      return;
    }
    throw error;
  }
  for (const w of overview.wallets) {
    for (const s of w.stakeAccounts) {
      accounts.push({ rewardAddress: s.rewardAddress, lovelace: BigInt(s.lovelace ?? 0), walletLabel: w.label ?? s.sourceWallet, walletName: w.name, accountIndex: s.accountIndex, linked: s.linked, label: `${w.name}${s.accountIndex === null ? '' : ` · Account ${s.accountIndex}`}${s.linked ? '' : ' · watched'} — ${auth.formatAda(s.lovelace)} ₳` });
    }
  }
  // Start with the account holding the most ada: minting needs a little.
  const richest = accounts.reduce((best, a) => (!best || a.lovelace > best.lovelace ? a : best), null);
  $('#from').replaceChildren(...(accounts.length
    ? accounts.map((a) => el('option', { value: a.rewardAddress, textContent: a.label, selected: a === richest }))
    : [el('option', { value: '', textContent: 'No account yet: add a wallet first' })]));
  await refreshSigners();
  $('#from').addEventListener('change', renderSignStatus);
  const inAnHour = new Date(Date.now() + 24 * 3600 * 1000);
  $('#lock-at').value = new Date(inAnHour.getTime() - inAnHour.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  for (const b of doc.querySelectorAll('#kind-tabs button')) {
    b.addEventListener('click', () => {
      if ($('#form').hidden) showForm();
      setKind(b.dataset.kind);
    });
  }
  $('#decimals').addEventListener('input', () => {
    const d = Number($('#decimals').value) || 0;
    $('#amount-hint').textContent = d ? `Up to ${d} decimal place${d === 1 ? '' : 's'}.` : 'Whole tokens only.';
  });

  $('#form').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('#form-error').textContent = '';
    const built = mintRequest({
      kind,
      payFrom: $('#from').value,
      name: $('#name').value,
      nftName: $('#nft-name').value,
      ticker: $('#ticker').value,
      decimals: $('#decimals').value,
      amount: $('#amount').value,
      description: $('#description').value,
      image: $('#image').value,
      lock: doc.querySelector('input[name="lock"]:checked')?.value,
      lockAt: $('#lock-at').value,
    });
    if (built.error) {
      $('#form-error').textContent = built.error;
      return;
    }
    $('#review-btn').disabled = true;
    try {
      quote = await ask('/v1/assets/mint', built.body);
      showReview(quote, built.body.image);
    } catch (error) {
      $('#form-error').textContent = messageOf(error);
    } finally {
      $('#review-btn').disabled = false;
    }
  });
  $('#back').addEventListener('click', async () => {
    if (quote?.id) await api('/v1/assets/cancel', { method: 'POST', body: { id: quote.id } }).catch(() => {});
    showForm();
  });
  $('#sign').addEventListener('click', async () => {
    $('#sign-error').textContent = '';
    $('#sign').disabled = true;
    try {
      await finished(quote, await sign(quote, $('#from').value));
    } catch (error) {
      $('#sign-error').textContent = messageOf(error);
      refreshSigners();
    } finally {
      $('#sign').disabled = false;
    }
  });
  $('#again').addEventListener('click', showForm);
  await renderMine();
  $('#main').hidden = false;
  showSignedIn();
}

if (doc?.querySelector('#create-card')) page();
