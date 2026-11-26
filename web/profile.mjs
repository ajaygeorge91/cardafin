// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The profile page: who you are here, every way you sign in, your sessions.
// The rules (last method stays, a code to turn things off) are the server's;
// this page shows them and greys out what would be refused, with the reason.

import { messageOf } from './api.mjs';
import {
  attachWallet,
  changeUsername,
  checkUsername,
  describeUserAgent,
  googleConfig,
  googleErrorMessage,
  googleStartUrl,
  myProfile,
  removePassword,
  revokeSession,
  sessionList,
  setDisplayName,
  setPassword,
  shortAddress,
  signInMethods,
  signOut,
  signOutOthers,
  startEmailLink,
  totpDisable,
  totpEnable,
  totpSetup,
  unlinkEmail,
  unlinkGoogle,
  unlinkWallet,
  usernameRules,
  verifyEmailLink,
} from './auth.mjs';
import { showSignedIn } from './nav.mjs';
import { discoverWallets } from './wallet.mjs';

const $ = (selector) => document.querySelector(selector);
const dateFmt = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

let profile;
let methods;
let googleOn = false;

// What the URL says just happened, read once and cleared.
const params = new URLSearchParams(location.search);
const justAttached = params.has('attached');
const googleConnected = params.get('google') === 'connected';
const urlError = googleErrorMessage(params.get('error'));
if (params.toString()) history.replaceState(null, '', `/profile${location.hash}`);

function toast(text) {
  const el = $('#toast');
  el.textContent = text;
  el.classList.add('show');
  setTimeout(() => el.classList.remove('show'), 2600);
}

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c !== undefined && c !== null && c !== false));
  return node;
}

function ago(ms) {
  if (!ms) return 'never';
  const minutes = Math.round((Date.now() - ms) / 60000);
  if (minutes < 2) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 60 * 24) return `${Math.round(minutes / 60)} h ago`;
  if (minutes < 60 * 24 * 2) return 'yesterday';
  return dateFmt.format(ms);
}

async function busy(button, fn) {
  const label = button.textContent;
  button.disabled = true;
  try {
    return await fn();
  } finally {
    button.disabled = false;
    button.textContent = label;
  }
}

function problem(text) {
  $('#problem').hidden = !text;
  $('#problem-text').textContent = text ?? '';
}

// --- icons: plain line marks, one per kind of method ------------------------------------------

const SVG = {
  email: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/></svg>',
  password: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>',
  totp: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="7" y="3" width="10" height="18" rx="2"/><path d="M11 17.5h2"/></svg>',
};

function icon(kind, letter) {
  const span = el('span', { className: 'ic' });
  if (SVG[kind]) span.innerHTML = SVG[kind];
  else span.textContent = letter;
  return span;
}

function button(text, { primary = false, disabled = false, onClick, id } = {}) {
  const b = el('button', { type: 'button', className: `btn ${primary ? 'btn-primary' : 'btn-ghost'}`, textContent: text, disabled });
  if (id) b.id = id;
  if (onClick) b.addEventListener('click', () => onClick(b));
  return b;
}

function methodRow({ kind, letter, title, sub, tag, actions = [], why, data = {} }) {
  const row = el('div', { className: kind === 'session' ? 'mrow plain' : 'mrow' },
    kind === 'session' ? null : icon(kind, letter),
    el('div', { className: 'grow' }, el('b', { textContent: title }), el('small', { textContent: sub })),
    tag ? el('span', { className: `tag ${tag.tone ?? 'blue'}`, textContent: tag.text }) : null,
    el('div', { className: 'acts' }, ...actions),
    why ? el('p', { className: 'why', textContent: why }) : null);
  for (const [k, v] of Object.entries(data)) row.dataset[k] = v;
  return row;
}

// --- profile card ---------------------------------------------------------------------------

function renderProfile() {
  const name = profile.username ?? '';
  $('#username').textContent = profile.displayName ?? `@${name}`;
  $('#handle').textContent = profile.displayName ? `@${name}` : '';
  $('#handle').hidden = !profile.displayName;
  $('#avatar').textContent = (profile.displayName ?? name).charAt(0).toUpperCase() || '·';
  $('#edit-display').textContent = profile.displayName ? 'Edit name' : 'Add a name';
  $('#username-value').textContent = `@${name}`;
  $('#public-path').textContent = `/@${name}`;
  $('#public-link').href = `/@${name}`;
  $('#member-since').textContent = `Member since ${dateFmt.format(profile.createdAt)}.`;
}

$('#edit-display').addEventListener('click', () => {
  $('#display-form').hidden = false;
  $('#display-input').value = profile.displayName ?? '';
  $('#display-input').focus();
});
$('#cancel-display').addEventListener('click', () => {
  $('#display-form').hidden = true;
});
$('#display-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    profile = await setDisplayName($('#display-input').value);
    $('#display-form').hidden = true;
    renderProfile();
    showSignedIn();
    toast('Saved.');
  } catch (error) {
    toast(messageOf(error));
  }
});

// --- dialogs -------------------------------------------------------------------------------------

for (const close of document.querySelectorAll('dialog [data-close]')) {
  close.addEventListener('click', () => close.closest('dialog').close());
}

/** Ask before removing something. Resolves once it is done, or the dialog is closed. */
function confirmThen({ title, text, ok = 'Remove', run }) {
  const dlg = $('#dlg-confirm');
  $('#dlg-confirm-title').textContent = title;
  $('#confirm-text').textContent = text;
  $('#confirm-ok').textContent = ok;
  $('#confirm-error').textContent = '';
  $('#confirm-form').onsubmit = async (event) => {
    event.preventDefault();
    try {
      await busy($('#confirm-ok'), run);
      dlg.close();
      await refresh();
    } catch (error) {
      $('#confirm-error').textContent = messageOf(error);
    }
  };
  dlg.showModal();
}

// --- sign-in methods ---------------------------------------------------------------------------

function renderMethods() {
  const rows = [];
  const emails = methods.emails;
  for (const email of emails) {
    rows.push(methodRow({
      kind: 'email',
      title: 'Email',
      sub: `${email.email} · code by email`,
      tag: { text: 'Verified' },
      actions: [
        button('Change', { onClick: () => openEmail(email.email) }),
        emails.length > 1 ? button('Remove', {
          disabled: !email.removable,
          onClick: () => confirmThen({ title: 'Remove this email?', text: `You can no longer sign in with ${email.email}.`, run: () => unlinkEmail(email.email) }),
        }) : null,
      ],
      why: emails.length > 1 && !email.removable ? email.reason : null,
    }));
  }

  const g = methods.google;
  rows.push(methodRow({
    kind: 'google',
    letter: 'G',
    title: 'Google',
    sub: g.linked ? g.email ?? 'Connected' : googleOn ? 'Not connected' : 'Not set up on this server',
    tag: g.linked ? { text: 'Linked' } : null,
    actions: [
      g.linked
        ? button('Disconnect', {
          disabled: !g.removable,
          onClick: () => confirmThen({ title: 'Disconnect Google?', text: 'You can no longer sign in with it.', ok: 'Disconnect', run: unlinkGoogle }),
        })
        : button('Connect', { primary: true, disabled: !googleOn, id: 'google-connect', onClick: () => location.assign(googleStartUrl('link')) }),
    ],
    why: g.linked && !g.removable ? g.reason : null,
  }));

  const pw = methods.password;
  rows.push(methodRow({
    kind: 'password',
    title: 'Password',
    sub: pw.set ? `Set ${dateFmt.format(pw.updatedAt)} · with your email` : 'Not set',
    actions: pw.set
      ? [
        button('Change', { onClick: () => openPassword(true) }),
        button('Remove', {
          disabled: !pw.removable,
          onClick: () => confirmThen({ title: 'Remove your password?', text: 'You will sign in with an email code, Google or a wallet.', run: removePassword }),
        }),
      ]
      : [button('Set password', { primary: true, onClick: () => openPassword(false) })],
    why: pw.set && !pw.removable ? pw.reason : null,
  }));

  const t = methods.totp;
  rows.push(methodRow({
    kind: 'totp',
    title: 'Authenticator app',
    sub: t.enabled ? `On · ${t.recoveryCodesLeft} recovery code${t.recoveryCodesLeft === 1 ? '' : 's'} left` : 'One-time code at sign-in · off',
    tag: t.enabled ? { text: 'On', tone: 'green' } : null,
    actions: t.enabled ? [button('Turn off', { onClick: openTotpOff })] : [button('Set up', { primary: true, onClick: openTotp })],
  }));
  $('#methods').replaceChildren(...rows);

  const wallets = methods.wallets;
  $('#wallet-methods').replaceChildren(...(wallets.length
    ? wallets.map((w) => methodRow({
      kind: 'wallet',
      letter: (w.label ?? 'W').charAt(0).toUpperCase(),
      title: w.label ?? 'Wallet',
      sub: `${shortAddress(w.rewardAddress, 12, 6)} · ${w.lastUsedAt ? `last used ${ago(w.lastUsedAt)}` : `added ${dateFmt.format(w.linkedAt)}`}`,
      tag: { text: 'Linked' },
      actions: [button('Disconnect', {
        disabled: !w.removable,
        onClick: () => confirmThen({ title: `Disconnect ${w.label ?? 'this wallet'}?`, text: 'It can no longer sign you in. Sessions it opened end.', ok: 'Disconnect', run: () => unlinkWallet(w.rewardAddress) }),
      })],
      why: w.removable ? null : w.reason,
      data: { stakeAddresses: w.rewardAddress },
    }))
    : [el('div', { className: 'mrow' }, el('small', { className: 'muted', textContent: 'No wallet attached yet.' }))]));
}

// --- password --------------------------------------------------------------------------------

function openPassword(change) {
  $('#dlg-password-title').textContent = change ? 'Change password' : 'Set a password';
  $('#current-field').hidden = !change;
  $('#current-password').value = '';
  $('#new-password').value = '';
  $('#password-error').textContent = '';
  $('#dlg-password').showModal();
  (change ? $('#current-password') : $('#new-password')).focus();
}

$('#password-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('#password-error').textContent = '';
  const next = $('#new-password').value;
  if (next.length < 8) {
    $('#password-error').textContent = 'A password needs at least 8 characters.';
    return;
  }
  try {
    await busy($('#password-save'), () => setPassword(next, methods.password.set ? $('#current-password').value : undefined));
    $('#dlg-password').close();
    toast(methods.password.set ? 'Password changed.' : 'Password set.');
    await refresh();
  } catch (error) {
    $('#password-error').textContent = messageOf(error);
  }
});

// --- authenticator app -----------------------------------------------------------------------

let totpStage = 'setup';

async function openTotp() {
  try {
    const { secret, uri } = await totpSetup();
    totpStage = 'setup';
    $('#totp-secret').textContent = secret.replace(/(.{4})/g, '$1 ').trim();
    $('#totp-uri').href = uri;
    $('#totp-code').value = '';
    $('#totp-error').textContent = '';
    $('#totp-setup').hidden = false;
    $('#totp-done').hidden = true;
    $('#totp-cancel').hidden = false;
    $('#totp-submit').textContent = 'Turn on';
    $('#dlg-totp').showModal();
    $('#totp-code').focus();
  } catch (error) {
    toast(messageOf(error));
  }
}

$('#totp-code').addEventListener('input', (event) => {
  event.target.value = event.target.value.replace(/\D/g, '').slice(0, 6);
});

$('#totp-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (totpStage === 'done') {
    $('#dlg-totp').close();
    return;
  }
  $('#totp-error').textContent = '';
  try {
    const { recoveryCodes } = await busy($('#totp-submit'), () => totpEnable($('#totp-code').value));
    totpStage = 'done';
    $('#recovery-codes').replaceChildren(...recoveryCodes.map((c) => el('span', { textContent: c })));
    $('#totp-setup').hidden = true;
    $('#totp-done').hidden = false;
    $('#totp-cancel').hidden = true;
    $('#totp-submit').textContent = 'Done';
    await refresh();
  } catch (error) {
    $('#totp-error').textContent = messageOf(error);
    $('#totp-code').select();
  }
});

$('#copy-codes').addEventListener('click', async () => {
  const text = [...$('#recovery-codes').children].map((c) => c.textContent).join('\n');
  try {
    await navigator.clipboard.writeText(text);
    toast('Copied.');
  } catch {
    toast('Select the codes and copy them.');
  }
});

function openTotpOff() {
  $('#totp-off-code').value = '';
  $('#totp-off-error').textContent = '';
  $('#dlg-totp-off').showModal();
  $('#totp-off-code').focus();
}

$('#totp-off-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('#totp-off-error').textContent = '';
  try {
    await busy($('#totp-off-submit'), () => totpDisable($('#totp-off-code').value.trim()));
    $('#dlg-totp-off').close();
    toast('Two-step verification is off.');
    await refresh();
  } catch (error) {
    $('#totp-off-error').textContent = messageOf(error);
  }
});

// --- email: change ----------------------------------------------------------------------------

let replacing = '';
let pendingEmail = '';

function openEmail(current) {
  replacing = current;
  pendingEmail = '';
  $('#new-email').value = '';
  $('#new-email').disabled = false;
  $('#email-code').value = '';
  $('#email-code-field').hidden = true;
  $('#email-error').textContent = '';
  $('#email-submit').textContent = 'Send code';
  $('#dlg-email').showModal();
  $('#new-email').focus();
}

$('#email-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('#email-error').textContent = '';
  try {
    if (!pendingEmail) {
      const address = $('#new-email').value.trim();
      const sent = await busy($('#email-submit'), () => startEmailLink(address));
      pendingEmail = address;
      $('#email-sent-to').textContent = sent.sentTo;
      $('#new-email').disabled = true;
      $('#email-code-field').hidden = false;
      $('#email-submit').textContent = 'Verify & replace';
      $('#email-code').focus();
      return;
    }
    await busy($('#email-submit'), () => verifyEmailLink(pendingEmail, $('#email-code').value.replace(/\D/g, ''), replacing));
    $('#dlg-email').close();
    toast('Email changed.');
    profile = await myProfile();
    await refresh();
  } catch (error) {
    $('#email-error').textContent = messageOf(error);
  }
});

// --- username: change -------------------------------------------------------------------------

let usernameSeq = 0;
$('#change-username').addEventListener('click', () => {
  $('#new-username').value = profile.username ?? '';
  $('#username-hint').textContent = '';
  $('#username-error').textContent = '';
  $('#dlg-username').showModal();
  $('#new-username').select();
});

$('#new-username').addEventListener('input', async (event) => {
  const value = event.target.value;
  const seq = ++usernameSeq;
  const rules = usernameRules(value);
  if (!Object.values(rules).every(Boolean)) {
    $('#username-hint').textContent = '3 to 30 letters, numbers or underscores, starting with a letter.';
    return;
  }
  if (value.trim().toLowerCase() === profile.username) {
    $('#username-hint').textContent = 'That is your username now.';
    return;
  }
  try {
    const result = await checkUsername(value);
    if (seq === usernameSeq) $('#username-hint').textContent = result.available ? `@${result.username} is available.` : result.message ?? 'Not available.';
  } catch {
    // the save will say what is wrong
  }
});

$('#username-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('#username-error').textContent = '';
  try {
    profile = await busy($('#username-save'), () => changeUsername($('#new-username').value));
    $('#dlg-username').close();
    renderProfile();
    showSignedIn();
    toast(`You are @${profile.username} now.`);
  } catch (error) {
    $('#username-error').textContent = messageOf(error);
  }
});

// --- attach a wallet ------------------------------------------------------------------------------

$('#attach-wallet').addEventListener('click', () => {
  const picker = $('#wallet-picker');
  const wallets = discoverWallets(globalThis.cardano);
  $('#wallet-error').textContent = '';
  picker.replaceChildren(...(wallets.length
    ? wallets.map((wallet) => {
      const b = el('button', { type: 'button', className: 'wallet-btn' },
        typeof wallet.icon === 'string' && wallet.icon.startsWith('data:image/') ? el('img', { src: wallet.icon, alt: '' }) : el('span', { className: 'wallet-icon', textContent: wallet.name.charAt(0) }),
        el('span', { textContent: wallet.name }),
        el('span', { className: 'go', textContent: '›' }));
      b.addEventListener('click', async () => {
        $('#wallet-error').textContent = '';
        try {
          b.disabled = true;
          await attachWallet(wallet);
          $('#dlg-wallet').close();
          toast('Wallet attached.');
          await refresh();
        } catch (error) {
          $('#wallet-error').textContent = messageOf(error);
        } finally {
          b.disabled = false;
        }
      });
      return b;
    })
    : [el('div', { className: 'notice' }, el('span', { className: 'dot', textContent: 'i' }), el('div', {}, el('b', { textContent: 'No Cardano wallet in this browser. ' }), 'Install one such as Lace or Eternl, then reload.'))]));
  $('#dlg-wallet').showModal();
});

// --- sessions ------------------------------------------------------------------------------------

const METHOD_NAMES = { 'email-code': 'email code', password: 'password', wallet: 'wallet', google: 'Google' };

function renderSessions(list) {
  const others = list.filter((s) => !s.current).length;
  $('#signout-others').hidden = others === 0;
  $('#session-rows').replaceChildren(...list.map((s) => {
    const device = s.client === 'app' ? 'cardafin app' : describeUserAgent(s.userAgent);
    const via = s.signedInWith.kind === 'wallet' ? s.signedInWith.label ?? 'a wallet' : METHOD_NAMES[s.method] ?? s.method ?? 'email';
    return methodRow({
      kind: 'session',
      letter: device.charAt(0),
      title: device,
      sub: `Signed in with ${via}${s.current ? '' : ` · active ${ago(s.lastSeenAt)}`}`,
      tag: s.current ? { text: 'This device' } : null,
      actions: [s.current
        ? button('Sign out', { onClick: () => leave(signOut, 'Signed out.') })
        : button('Revoke', {
          onClick: async (b) => {
            try {
              await busy(b, () => revokeSession(s.id));
              toast('Signed out there.');
              await refresh();
            } catch (error) {
              toast(messageOf(error));
            }
          },
        })],
    });
  }));
}

$('#signout-others').addEventListener('click', async () => {
  try {
    const { revoked } = await signOutOthers();
    toast(`Signed out of ${revoked} other session${revoked === 1 ? '' : 's'}.`);
    await refresh();
  } catch (error) {
    toast(messageOf(error));
  }
});

async function leave(fn, message) {
  try {
    await fn();
  } finally {
    sessionStorage.setItem('cardafin:flash', message);
    location.assign('/');
  }
}
$('#signout').addEventListener('click', () => leave(signOut, 'Signed out.'));

// --- the settings nav: the section in view is the current one ------------------------------------

function trackSections() {
  const links = [...document.querySelectorAll('#side a')];
  const mark = (id) => links.forEach((a) => (a.getAttribute('href') === `#${id}` ? a.setAttribute('aria-current', 'true') : a.removeAttribute('aria-current')));
  links.forEach((a) => a.addEventListener('click', () => mark(a.getAttribute('href').slice(1))));
  if (!('IntersectionObserver' in globalThis)) return;
  const seen = new Map();
  const observer = new IntersectionObserver((entries) => {
    for (const e of entries) seen.set(e.target.id, e.isIntersecting ? e.intersectionRatio : 0);
    const best = [...seen.entries()].sort((a, b) => b[1] - a[1])[0];
    if (best && best[1] > 0) mark(best[0]);
  }, { rootMargin: '-80px 0px -40% 0px', threshold: [0, 0.25, 0.5, 1] });
  for (const id of ['profile', 'sign-in', 'sessions', 'account']) observer.observe(document.getElementById(id));
}

// --- start ---------------------------------------------------------------------------------------

function showWelcome() {
  const welcome = $('#welcome');
  welcome.hidden = true;
  if (justAttached) {
    welcome.hidden = false;
    $('#welcome-text').replaceChildren(el('b', { textContent: 'Wallet attached.' }), ' It signs you in to this profile now.');
  } else if (googleConnected) {
    welcome.hidden = false;
    $('#welcome-text').replaceChildren(el('b', { textContent: 'Google connected.' }), ' You can sign in with it now.');
  } else if (methods && methods.wallets.length === 0) {
    welcome.hidden = false;
    $('#welcome-text').replaceChildren(el('b', { textContent: `Welcome, @${profile.username}. ` }), 'Next, add the wallet you use, on your ', el('a', { href: '/wallets', textContent: 'Wallets page', style: 'color:var(--blue);font-weight:600' }), '.');
  }
}

async function refresh() {
  const [m, s] = await Promise.all([signInMethods(), sessionList().catch(() => ({ sessions: [] }))]);
  methods = m;
  renderMethods();
  renderSessions(s.sessions);
  showWelcome();
}

async function load() {
  try {
    profile = await myProfile();
  } catch {
    location.replace('/signin');
    return false;
  }
  if (profile.needs === 'username') {
    location.replace('/signin');
    return false;
  }
  googleOn = await googleConfig().then((c) => c.configured).catch(() => false);
  renderProfile();
  $('#main').hidden = false;
  try {
    await refresh();
  } catch (error) {
    problem(messageOf(error));
  }
  if (urlError) problem(urlError);
  trackSections();
  if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
  return true;
}

await load();
showSignedIn();
