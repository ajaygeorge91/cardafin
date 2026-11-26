// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Send: to whom, from which account, what — then review, sign in the
// wallet, done. The pure helpers at the top are tested (send.test.mjs);
// the page below them runs only in a browser.

/** What the “to” box holds: an address, an email, or a username (with or without @). */
export function recipientOf(text) {
  const t = String(text ?? '').trim();
  if (/^(addr|addr_test)1[0-9a-z]+$/.test(t)) return { address: t };
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t)) return { email: t.toLowerCase() };
  const name = t.replace(/^@/, '').toLowerCase();
  return /^[a-z0-9_]{3,30}$/.test(name) ? { username: name } : null;
}

/** The amounts to send, as the API wants them: smallest units, as strings; nothing empty or zero. */
export function amountsOf(rows, toSmallest) {
  const out = {};
  for (const r of rows) {
    if (String(r.value ?? '').trim() === '') continue;
    const q = toSmallest(r.value, r.decimals);
    if (q === null) return { error: `${r.name}: that amount is not a number with at most ${r.decimals} decimals` };
    if (BigInt(q) > BigInt(r.max)) return { error: `${r.name}: you have ${r.maxText}` };
    if (BigInt(q) > 0n) out[r.unit] = q;
  }
  return Object.keys(out).length ? { amounts: out } : { error: 'Enter an amount to send.' };
}

async function page() {
  const { messageOf } = await import('./api.mjs');
  const auth = await import('./auth.mjs');
  const { el, assetMark } = await import('./holdings.mjs');
  const { showSignedIn } = await import('./nav.mjs');
  const { discoverWallets } = await import('./wallet.mjs');
  const { browserSigners, signElsewhere, signState, signStatusLine } = await import('./signer.mjs');
  const $ = (s) => document.querySelector(s);
  const params = new URLSearchParams(location.search);

  let to = null; // { username, displayName } | { email } | { address } | { account, label }
  let mode = params.get('mode') === 'own' ? 'own' : 'person';
  let signers = [];
  let accounts = []; // pay-from choices: { rewardAddress, label, walletId, walletLabel, lovelace }
  let holdings = new Map(); // unit → { unit, name, ticker, decimals, kind, quantity, image }; ADA is one of them
  let rows = []; // { unit, name, decimals, value, max, maxText, image, kind }
  const views = new Map(); // walletId → its wallet view, fetched once
  let quote = null;
  let timer = null;

  function toast(text) {
    const t = $('#toast');
    t.textContent = text;
    t.classList.add('show');
    setTimeout(() => t.classList.remove('show'), 2600);
  }

  // --- to -----------------------------------------------------------------------------

  function avatar(kind, text) {
    return el('span', { className: `av${kind === 'email' ? ' email' : kind === 'address' ? ' addr' : ''}`, textContent: kind === 'email' ? '@' : kind === 'address' ? '#' : text.charAt(0).toUpperCase() });
  }

  function choose(next) {
    to = next;
    $('#suggest').hidden = true;
    if (!to) {
      $('#chosen').hidden = true;
      $('#to-box').hidden = false;
      $('#to').focus();
      return;
    }
    const [title, sub, kind] = 'username' in to
      ? [to.displayName ?? `@${to.username}`, `@${to.username} · one-time address`, 'username']
      : 'email' in to
        ? [to.email, 'By email · must be on cardafin with a wallet', 'email']
        : [`${to.address.slice(0, 24)}…${to.address.slice(-10)}`, 'An address', 'address'];
    const clear = el('button', { type: 'button', className: 'btn btn-quiet btn-sm x', textContent: 'Change' });
    clear.addEventListener('click', () => choose(null));
    $('#chosen').replaceChildren(avatar(kind, title), el('div', {}, el('b', { textContent: title }), el('small', { textContent: sub })), clear);
    $('#chosen').hidden = false;
    $('#to-box').hidden = true;
  }

  let searchSeq = 0;
  async function suggest() {
    const text = $('#to').value;
    const seq = ++searchSeq;
    const box = $('#suggest');
    if (text.trim().length < 2) {
      box.hidden = true;
      return;
    }
    const local = recipientOf(text);
    let found = { kind: 'none', people: [] };
    try {
      found = await auth.searchPayees(text);
    } catch {
      // offline: still offer what was typed
    }
    if (seq !== searchSeq) return;
    const items = [];
    for (const p of found.people) {
      const b = el('button', { type: 'button' }, avatar('username', p.displayName ?? p.username), el('div', {}, el('b', { textContent: p.displayName ?? `@${p.username}` }), el('small', { textContent: `@${p.username}` })));
      b.addEventListener('click', () => choose({ username: p.username, displayName: p.displayName }));
      b.dataset.username = p.username;
      items.push(b);
    }
    if (found.kind === 'email' && local?.email) {
      const b = el('button', { type: 'button' }, avatar('email', ''), el('div', {}, el('b', { textContent: local.email }), el('small', { textContent: 'Pay this email' })));
      b.addEventListener('click', () => choose(local));
      items.push(b);
    }
    if (found.kind === 'address') {
      const valid = found.address?.valid;
      const b = el('button', { type: 'button', disabled: !valid }, avatar('address', ''), el('div', {}, el('b', { textContent: valid ? 'Pay this address' : 'Not an address on this network' }), el('small', { textContent: valid ? text.trim().slice(0, 40) + '…' : found.address?.reason ?? '' })));
      if (valid) b.addEventListener('click', () => choose({ address: text.trim() }));
      items.push(b);
    }
    if (items.length === 0 && found.kind === 'username') items.push(el('div', { className: 'hint', style: 'padding:8px 10px', textContent: 'No one found. Try an exact username, email or address.' }));
    box.replaceChildren(...items);
    box.hidden = items.length === 0;
  }
  $('#to').addEventListener('input', () => { suggest(); });
  $('#to').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      $('#suggest button:not([disabled])')?.click();
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      $('#suggest button')?.focus();
    }
  });

  // --- from and what ---------------------------------------------------------------------------

  /** What one account holds, ADA among the rest: unit → holding. */
  async function holdingsOf(a) {
    const out = new Map();
    let acct = null;
    try {
      if (!views.has(a.walletId)) views.set(a.walletId, await auth.walletView(a.walletId));
      acct = views.get(a.walletId).stakeAccounts.find((s) => s.rewardAddress === a.rewardAddress);
    } catch {
      // keep ADA only
    }
    a.lovelace = acct?.portfolio.lovelace ?? a.lovelace;
    a.locked = acct?.portfolio.lockedLovelace ?? '0';
    if (BigInt(a.lovelace) > 0n) out.set('lovelace', { unit: 'lovelace', name: 'ADA', ticker: 'ADA', decimals: 6, kind: 'ada', quantity: String(a.lovelace) });
    for (const t of [...(acct?.portfolio.tokens ?? []), ...(acct?.portfolio.nfts ?? [])]) out.set(t.unit, t);
    return out;
  }

  const labelOf = (h) => (h.kind === 'ada' ? 'ADA' : h.ticker && h.ticker !== h.name ? `${h.ticker} · ${h.name}` : h.name);
  const amountOf = (h) => (h.kind === 'ada' ? auth.formatAda(h.quantity) : auth.formatQuantity(h.quantity, h.decimals));
  const rowOf = (h, value = '') => ({ unit: h.unit, name: labelOf(h), decimals: h.decimals, value, max: h.quantity, maxText: `${amountOf(h)}${h.kind === 'ada' ? ' ADA' : ''}`, image: h.image, kind: h.kind, ticker: h.ticker });

  async function loadHoldings() {
    const a = accounts.find((x) => x.rewardAddress === $('#from').value);
    holdings = new Map();
    if (!a) return;
    holdings = await holdingsOf(a);
    const spendable = BigInt(a.lovelace) - BigInt(a.locked ?? 0);
    $('#from-hint').textContent = `${auth.formatAda(spendable)} ADA spendable · ${holdings.size} asset${holdings.size === 1 ? '' : 's'} · the recipient can see this account.`;
    rows = rows.filter((r) => holdings.has(r.unit)).map((r) => rowOf(holdings.get(r.unit), r.value));
    renderAssets();
  }

  function renderAssets() {
    $('#assets').replaceChildren(...rows.map((r, i) => {
      const input = el('input', { className: 'input', value: r.value, placeholder: r.kind === 'nft' ? '1' : '0', inputMode: 'decimal' });
      input.setAttribute('aria-label', `Amount of ${r.name}`);
      input.addEventListener('input', () => { r.value = input.value; });
      const rm = el('button', { type: 'button', className: 'rm', textContent: 'Remove' });
      rm.setAttribute('aria-label', `Remove ${r.name}`);
      rm.addEventListener('click', () => { rows.splice(i, 1); renderAssets(); });
      const row = el('div', { className: 'asset-row' }, assetMark(r), el('div', { className: 'what' }, el('b', { textContent: r.name }), el('small', { textContent: `You have ${r.maxText}` })), input, rm);
      row.dataset.unit = r.unit;
      return row;
    }));
    const add = $('#add-asset');
    const left = [...holdings.values()].filter((h) => !rows.some((r) => r.unit === h.unit));
    add.hidden = left.length === 0;
    add.replaceChildren(el('option', { value: '', textContent: rows.length ? 'Add another asset' : 'Choose an asset' }), ...left.map((h) => el('option', { value: h.unit, textContent: `${labelOf(h)}${h.kind === 'nft' ? ' (NFT)' : ''} — ${amountOf(h)}` })));
    $('#assets-empty').hidden = rows.length > 0 || holdings.size === 0;
    $('#assets-none').hidden = holdings.size > 0;
  }

  function pick(unit) {
    const h = holdings.get(unit);
    if (!h || rows.some((r) => r.unit === unit)) return;
    rows.push(rowOf(h, h.kind === 'nft' ? '1' : ''));
    renderAssets();
    $(`#assets [data-unit="${h.unit}"] input`)?.focus();
  }

  $('#add-asset').addEventListener('change', (e) => pick(e.target.value));
  // --- who can sign, and moving between your own accounts -----------------------------------------

  function renderFromOptions() {
    for (const o of $('#from').options) {
      const a = accounts.find((x) => x.rewardAddress === o.value);
      if (a) o.textContent = `${a.label}${signState(a, signers).state === 'now' ? ' · can sign now' : ''}`;
    }
  }

  function renderSignStatus() {
    const a = accounts.find((x) => x.rewardAddress === $('#from').value);
    $('#sign-status').replaceChildren(...(a ? [signStatusLine(a, signers, refreshSigners)] : []));
  }

  async function refreshSigners() {
    signers = await browserSigners();
    renderFromOptions();
    renderSignStatus();
    renderOwn();
  }

  function renderOwn() {
    const keep = $('#to-own').value;
    const others = accounts.filter((a) => a.rewardAddress !== $('#from').value);
    $('#to-own').replaceChildren(...others.map((a) => el('option', { value: a.rewardAddress, textContent: a.label })));
    if (keep && others.some((a) => a.rewardAddress === keep)) $('#to-own').value = keep;
  }

  function setMode(next) {
    mode = next;
    for (const b of document.querySelectorAll('#mode button')) b.classList.toggle('on', b.dataset.mode === mode);
    const own = mode === 'own';
    $('#to-own').hidden = !own;
    if (own) {
      $('#to-box').hidden = true;
      $('#chosen').hidden = true;
      to = null;
    } else choose(null);
    $('#to-hint').textContent = own
      ? 'To the next address of one of your own accounts. Only the fee leaves you.'
      : 'By username or email, it arrives at a one-time address only they know.';
    renderOwn();
  }
  for (const b of document.querySelectorAll('#mode button')) b.addEventListener('click', () => setMode(b.dataset.mode));

  $('#from').addEventListener('change', () => {
    renderSignStatus();
    renderOwn();
    $('#coin-picker').open = false;
    $('#coins').replaceChildren();
    loadHoldings();
  });

  // --- choosing coins by hand (advanced) ---------------------------------------------------------

  $('#coin-picker').addEventListener('toggle', async () => {
    if (!$('#coin-picker').open || $('#coins').childElementCount) return;
    $('#coins').replaceChildren(el('p', { className: 'hint', textContent: 'Loading…' }));
    try {
      const { coins } = await auth.accountCoins($('#from').value);
      $('#coins').replaceChildren(...coins.map((c) => {
        const tokens = Object.keys(c.assets).length;
        const box = el('input', { type: 'checkbox', value: c.ref });
        const row = el('label', { className: 'coin-row' }, box,
          el('span', { className: 'mono', textContent: `${c.address.slice(0, 18)}…${c.address.slice(-6)}` }),
          el('b', { textContent: `${auth.formatAda(c.lovelace)} ADA${tokens ? ` + ${tokens} token${tokens === 1 ? '' : 's'}` : ''}` }));
        row.dataset.coin = c.ref;
        return row;
      }));
      if (!coins.length) $('#coins').replaceChildren(el('p', { className: 'hint', textContent: 'This account holds no coins.' }));
    } catch (error) {
      $('#coins').replaceChildren(el('p', { className: 'error-text', textContent: messageOf(error) }));
    }
  });

  // --- review, sign, done ---------------------------------------------------------------------------

  function signingWallet() {
    const a = accounts.find((x) => x.rewardAddress === $('#from').value);
    const st = a ? signState(a, signers) : null;
    if (st?.signer) return st.signer.wallet;
    const wallets = discoverWallets(window.cardano);
    const wallet = wallets.find((w) => w.name === a?.walletLabel) ?? wallets[0];
    if (!wallet) throw new Error('No Cardano wallet in this browser to sign with.');
    return wallet;
  }

  function showDone(title, text, tx) {
    clearInterval(timer);
    $('#form').hidden = true;
    $('#review').hidden = true;
    $('#done').hidden = false;
    $('#done-title').textContent = title;
    $('#done-text').textContent = text;
    $('#done-tx').textContent = tx ? `Transaction ${tx}` : '';
  }

  function describe(unit, qty) {
    if (unit === 'lovelace') return `${auth.formatAda(qty)} ADA`;
    const a = quote.summary.assets.find((x) => x.unit === unit);
    return a?.kind === 'nft' ? a.name : `${auth.formatQuantity(qty, a?.decimals ?? 0)} ${a?.ticker ?? a?.name ?? unit.slice(56)}`;
  }

  function showReview() {
    const s = quote.summary;
    const name = s.to.displayName ?? s.to.label;
    const own = s.to.via === 'self';
    $('#review-who').replaceChildren(avatar(s.to.via === 'address' ? 'address' : s.to.via === 'email' && !s.to.displayName ? 'email' : 'username', name), el('div', {}, el('small', { className: 'muted', textContent: own ? 'You move to' : 'You send to' }), el('b', { textContent: name }), s.to.displayName ? el('small', { className: 'muted', textContent: s.to.label }) : own ? el('small', { className: 'muted', textContent: 'Your own account' }) : undefined));
    $('#review-gets').replaceChildren(...Object.entries(s.sends).map(([unit, q]) => {
      const a = unit === 'lovelace' ? { unit, name: 'ADA' } : s.assets.find((x) => x.unit === unit) ?? { unit, name: unit.slice(56) };
      const line = el('div', { className: 'gets-row' }, assetMark({ ...a, image: holdings.get(unit)?.image }), el('span', { className: 'grow', textContent: unit === 'lovelace' ? 'ADA' : a.ticker ?? a.name }), el('b', { textContent: unit === 'lovelace' ? auth.formatAda(q) : auth.formatQuantity(q, a.decimals ?? 0) }));
      line.dataset.unit = unit;
      return line;
    }));
    const lines = [];
    if (BigInt(s.minAdaAdded) > 0n) lines.push(['ADA sent with the tokens', `${auth.formatAda(s.minAdaAdded)} ADA`]);
    lines.push(['Network fee', `${auth.formatAda(s.fee)} ADA`]);
    lines.push(['From', `Account ${s.payFrom.accountIndex ?? '?'}`]);
    $('#review-lines').replaceChildren(...lines.map(([a, b]) => el('div', {}, el('span', { textContent: a }), el('span', { textContent: b }))));
    $('#review-private').hidden = !s.to.oneTime;
    $('#review-warning').hidden = !s.warning;
    $('#review-warning div').textContent = s.warning ?? '';
    $('#form').hidden = true;
    $('#review').hidden = false;
    $('#sign-error').textContent = '';
    const sent = Object.entries(s.sends).map(([u, q]) => describe(u, q)).join(' + ');
    $('#elsewhere').replaceChildren(signElsewhere({
      txHex: quote.txHex,
      submit: (witnessSetHex) => auth.submitSigned(quote.id, witnessSetHex),
      onDone: ({ txHash }) => showDone(own ? 'Moved' : 'Sent', `${sent} to ${name}.`, txHash),
    }));
    clearInterval(timer);
    const tick = () => {
      const left = Math.max(0, quote.expiresAt - Date.now());
      $('#clock').textContent = left > 0 ? `Sign within ${Math.floor(left / 60000)}:${String(Math.floor((left % 60000) / 1000)).padStart(2, '0')}` : 'Time ran out. Change something to start again.';
      $('#sign').disabled = left === 0;
    };
    tick();
    timer = setInterval(tick, 1000);
  }

  $('#form').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('#form-error').textContent = '';
    if (mode === 'own') {
      const target = accounts.find((a) => a.rewardAddress === $('#to-own').value);
      if (!target) {
        $('#form-error').textContent = 'Choose which of your accounts to move it to.';
        return;
      }
      to = { account: target.rewardAddress, label: target.name };
    }
    if (!to) {
      const typed = recipientOf($('#to').value);
      if (typed) choose(typed);
      else {
        $('#form-error').textContent = 'Choose who to pay.';
        return;
      }
    }
    const got = amountsOf(rows, auth.toSmallest);
    if (got.error) {
      $('#form-error').textContent = got.error;
      return;
    }
    const body = {
      to: 'account' in to ? { account: to.account } : 'username' in to ? { username: to.username } : 'email' in to ? { email: to.email } : { address: to.address },
      amounts: got.amounts,
      payFrom: $('#from').value,
      ...($('#note').value.trim() ? { note: $('#note').value.trim() } : {}),
    };
    const picked = [...document.querySelectorAll('#coins input:checked')].map((c) => c.value);
    if (picked.length) body.coins = picked;
    $('#review-btn').disabled = true;
    try {
      try {
        quote = await auth.quotePayment(body);
      } catch (error) {
        // An account cardafin has no key for: its wallet says where the change goes.
        if (error?.details?.reason !== 'need-change-address') throw error;
        body.changeAddress = await auth.walletAddressOf(signingWallet());
        quote = await auth.quotePayment(body);
      }
      showReview();
    } catch (error) {
      $('#form-error').textContent = messageOf(error);
    } finally {
      $('#review-btn').disabled = false;
    }
  });

  $('#cancel').addEventListener('click', async () => {
    clearInterval(timer);
    if (quote?.id) await auth.cancelPayment(quote.id).catch(() => {});
    quote = null;
    $('#review').hidden = true;
    $('#form').hidden = false;
  });

  $('#sign').addEventListener('click', async () => {
    $('#sign-error').textContent = '';
    $('#sign').disabled = true;
    try {
      const { txHash } = await auth.signAndSubmit(signingWallet(), quote);
      const name = quote.summary.to.displayName ?? quote.summary.to.label;
      showDone(quote.summary.to.via === 'self' ? 'Moved' : 'Sent', `${Object.entries(quote.summary.sends).map(([u, q]) => describe(u, q)).join(' + ')} to ${name}.`, txHash);
    } catch (error) {
      $('#sign-error').textContent = messageOf(error);
      $('#sign').disabled = false;
      refreshSigners();
    }
  });

  // --- start ------------------------------------------------------------------------------------------

  try {
    const [overview, settings] = await Promise.all([auth.myWallets(), auth.receiving()]);
    for (const w of overview.wallets) {
      for (const s of w.stakeAccounts) {
        const isInbox = s.rewardAddress === settings.inbox?.rewardAddress;
        accounts.push({ rewardAddress: s.rewardAddress, walletId: w.id, walletLabel: w.label ?? s.sourceWallet, walletName: w.name, accountIndex: s.accountIndex, linked: s.linked, name: `${w.name}${s.accountIndex === null ? '' : ` · Account ${s.accountIndex}`}`, hasKey: s.hasAccountKey, lovelace: s.lovelace, label: `${w.name}${s.accountIndex === null ? '' : ` · Account ${s.accountIndex}`}${isInbox ? ' (inbox)' : ''}${s.linked ? '' : ' · watch-only'}` });
      }
    }
    const preferred = params.get('from') ?? settings.payFrom?.rewardAddress;
    $('#from').replaceChildren(...accounts.map((a) => el('option', { value: a.rewardAddress, textContent: a.label, selected: a.rewardAddress === preferred })));
    await refreshSigners();
    if (!accounts.length) {
      $('#from').replaceChildren(el('option', { value: '', textContent: 'No account to pay from yet' }));
      $('#from-hint').textContent = 'Add a wallet on your Wallets page first.';
    }
    const unit = params.get('unit');
    if (unit) rows = [{ unit, value: '' }];
    await loadHoldings();
    if (unit && !holdings.has(unit)) {
      // the chosen account lacks it: pay from the first one that holds it
      for (const a of accounts) {
        if (a.rewardAddress === $('#from').value || !(await holdingsOf(a)).has(unit)) continue;
        $('#from').value = a.rewardAddress;
        renderSignStatus();
        renderOwn();
        rows = [{ unit, value: '' }];
        await loadHoldings();
        break;
      }
    }
    if (unit && holdings.has(unit) && !rows.length) pick(unit);
  } catch (error) {
    if (error?.status === 401) {
      location.replace('/signin');
      return;
    }
    $('#form-error').textContent = messageOf(error);
  }
  if (mode === 'own') setMode('own');
  else if (params.get('to')) {
    const typed = recipientOf(params.get('to'));
    if (typed) choose(typed);
  }
  $('#main').hidden = false;
  showSignedIn();
}

if (globalThis.document) await page();
