// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The sign-in page: email → code (or email + password) → [authenticator
// code] → username; Google (a round trip, back here only for the second step
// or an error); or wallet → (signed in | "not on a profile yet" → email →
// code → username → attach that wallet).

import { messageOf } from './api.mjs';
import {
  checkUsername,
  claimUsername,
  currentSession,
  attachWallet,
  finishTotp,
  forgetPendingWallet,
  googleConfig,
  googleErrorMessage,
  passwordSignIn,
  myProfile,
  pendingWallet,
  rememberPendingWallet,
  shortAddress,
  startEmail,
  usernameRules,
  verifyEmail,
  walletSignIn,
} from './auth.mjs';
import { discoverWallets } from './wallet.mjs';

const $ = (selector) => document.querySelector(selector);
const RESEND_SECONDS = 30;

let email = '';
let usePassword = false;
let ticket = '';
let useRecovery = false;

function show(step) {
  for (const section of document.querySelectorAll('[data-step]')) section.hidden = section.dataset.step !== step;
  const focus = { choose: '#email', 'no-account': '#email-2', code: '#code', totp: useRecovery ? '#recovery-code' : '#totp-code', username: '#username' }[step];
  if (focus) setTimeout(() => $(focus)?.focus(), 0);
}

function pageError(text) {
  $('#page-error').hidden = !text;
  $('#page-error-text').textContent = text ?? '';
}

/** After the first step: signed in, or one more (the authenticator app). */
async function afterStep(result) {
  if (result?.signedIn === false && result.needs === 'totp') {
    ticket = result.ticket;
    setRecovery(false);
    $('#totp-code').value = '';
    $('#totp-error').textContent = '';
    show('totp');
    return;
  }
  await afterSignIn();
}

function toast(text) {
  const el = $('#toast');
  el.textContent = text;
  el.classList.add('show');
  setTimeout(() => el.classList.remove('show'), 2600);
}

async function busy(button, fn) {
  const label = button.innerHTML;
  button.disabled = true;
  button.innerHTML = '<span class="spinner"></span>';
  try {
    return await fn();
  } finally {
    button.disabled = false;
    button.innerHTML = label;
  }
}

function showPending(pending) {
  for (const el of document.querySelectorAll('[data-pending-label]')) el.textContent = pending.label || 'Your wallet';
  for (const el of document.querySelectorAll('[data-pending-address]')) el.textContent = shortAddress(pending.rewardAddress, 18, 8);
  for (const el of document.querySelectorAll('[data-pending-initial]')) el.textContent = (pending.label || 'W').charAt(0).toUpperCase();
}

/** Where to go once signed in: finish the profile, attach a waiting wallet, or the profile page. */
async function afterSignIn() {
  const profile = await myProfile();
  if (profile.needs === 'username') {
    show('username');
    return;
  }
  const pending = pendingWallet();
  if (pending && !profile.wallets.some((w) => w.rewardAddress === pending.rewardAddress)) {
    showPending(pending);
    show('attach');
    return;
  }
  forgetPendingWallet();
  location.assign('/profile');
}

// --- email ------------------------------------------------------------------------

async function sendCode(address, errorEl, button) {
  errorEl.textContent = '';
  try {
    const sent = await busy(button, () => startEmail(address));
    email = address;
    $('#sent-to').textContent = sent.sentTo;
    $('#code').value = '';
    $('#code-error').textContent = '';
    startResendCooldown();
    show('code');
  } catch (error) {
    errorEl.textContent = messageOf(error);
  }
}

$('#email-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const address = $('#email').value.trim();
  if (!usePassword) {
    sendCode(address, $('#email-error'), $('#email-submit'));
    return;
  }
  $('#email-error').textContent = '';
  try {
    const result = await busy($('#email-submit'), () => passwordSignIn(address, $('#password').value));
    $('#password').value = '';
    await afterStep(result);
  } catch (error) {
    $('#email-error').textContent = messageOf(error);
    $('#password').select();
  }
});

function setPasswordMode(on) {
  usePassword = on;
  $('#password-field').hidden = !on;
  $('#password').required = on;
  $('#email-submit').textContent = on ? 'Sign in' : 'Continue';
  $('#password-toggle').textContent = on ? 'Email me a code instead' : 'Use a password instead';
  $('#email-error').textContent = '';
}

$('#password-toggle').addEventListener('click', () => {
  setPasswordMode(!usePassword);
  (usePassword && $('#email').value ? $('#password') : $('#email')).focus();
});

$('#email-form-2').addEventListener('submit', (event) => {
  event.preventDefault();
  sendCode($('#email-2').value.trim(), $('#email-error-2'), event.submitter ?? $('#email-form-2 button'));
});

$('#code').addEventListener('input', (event) => {
  const digits = event.target.value.replace(/\D/g, '').slice(0, 6);
  event.target.value = digits;
  if (digits.length === 6) $('#code-form').requestSubmit();
});

$('#code-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('#code-error').textContent = '';
  try {
    const result = await busy($('#code-submit'), () => verifyEmail(email, $('#code').value));
    await afterStep(result);
  } catch (error) {
    $('#code-error').textContent = messageOf(error);
    $('#code').select();
  }
});

let cooldown;
function startResendCooldown() {
  const button = $('#resend');
  let left = RESEND_SECONDS;
  clearInterval(cooldown);
  button.disabled = true;
  button.textContent = `Send a new code (${left}s)`;
  cooldown = setInterval(() => {
    left -= 1;
    if (left <= 0) {
      clearInterval(cooldown);
      button.disabled = false;
      button.textContent = 'Send a new code';
    } else {
      button.textContent = `Send a new code (${left}s)`;
    }
  }, 1000);
}

$('#resend').addEventListener('click', async () => {
  try {
    await startEmail(email);
    startResendCooldown();
    toast('A new code is on its way.');
  } catch (error) {
    $('#code-error').textContent = messageOf(error);
  }
});

for (const back of document.querySelectorAll('[data-back]')) {
  back.addEventListener('click', () => {
    forgetPendingWallet();
    ticket = '';
    show('choose');
  });
}

// --- the second step: authenticator app, or a recovery code ------------------------------------

function setRecovery(on) {
  useRecovery = on;
  $('#totp-code').hidden = on;
  $('#recovery-code').hidden = !on;
  $('#totp-label').htmlFor = on ? 'recovery-code' : 'totp-code';
  $('#totp-label').textContent = on ? 'Recovery code' : 'Code';
  $('#totp-sub').textContent = on ? 'Enter one of the recovery codes you saved. Each works once.' : 'Enter the 6-digit code from your authenticator app.';
  $('#recovery-toggle').textContent = on ? 'Use the app instead' : 'Use a recovery code';
  $('#totp-error').textContent = '';
}

$('#recovery-toggle').addEventListener('click', () => {
  setRecovery(!useRecovery);
  $(useRecovery ? '#recovery-code' : '#totp-code').focus();
});

$('#totp-code').addEventListener('input', (event) => {
  const digits = event.target.value.replace(/\D/g, '').slice(0, 6);
  event.target.value = digits;
  if (digits.length === 6) $('#totp-form').requestSubmit();
});

$('#totp-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('#totp-error').textContent = '';
  const code = (useRecovery ? $('#recovery-code') : $('#totp-code')).value.trim();
  try {
    await busy($('#totp-submit'), () => finishTotp(ticket, code));
    ticket = '';
    await afterSignIn();
  } catch (error) {
    $('#totp-error').textContent = messageOf(error);
    (useRecovery ? $('#recovery-code') : $('#totp-code')).select();
  }
});

// --- username -------------------------------------------------------------------------

let checkTimer;
let checkSeq = 0;
$('#username').addEventListener('input', (event) => {
  const value = event.target.value;
  const rules = usernameRules(value);
  for (const li of $('#rules').children) {
    const pass = rules[li.dataset.rule];
    li.classList.toggle('pass', value !== '' && pass);
    li.classList.toggle('fail', value !== '' && !pass);
  }
  const availability = $('#availability');
  availability.className = 'availability';
  availability.textContent = '';
  $('#username-submit').disabled = true;
  clearTimeout(checkTimer);
  if (!Object.values(rules).every(Boolean)) return;
  availability.textContent = 'Checking…';
  const seq = ++checkSeq;
  checkTimer = setTimeout(async () => {
    try {
      const result = await checkUsername(value);
      if (seq !== checkSeq) return;
      availability.classList.add(result.available ? 'yes' : 'no');
      availability.textContent = result.available ? `@${result.username} is available` : result.message ?? 'Not available.';
      $('#username-submit').disabled = !result.available;
    } catch (error) {
      if (seq === checkSeq) availability.textContent = messageOf(error);
    }
  }, 300);
});

$('#username-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('#username-error').textContent = '';
  try {
    await busy($('#username-submit'), () => claimUsername($('#username').value));
    await afterSignIn();
  } catch (error) {
    $('#username-error').textContent = messageOf(error);
  }
});

// --- wallets --------------------------------------------------------------------------------

function walletKey(wallet) {
  return Object.keys(window.cardano ?? {}).find((key) => window.cardano[key] === wallet);
}

function renderWallets() {
  const list = $('#wallet-list');
  const wallets = discoverWallets(window.cardano);
  list.replaceChildren();
  if (wallets.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'notice';
    empty.innerHTML = '<span class="dot">i</span><div><b>No Cardano wallet in this browser.</b> Install one such as Lace or Eternl, then reload.</div>';
    list.append(empty);
    return;
  }
  for (const wallet of wallets) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'wallet-btn';
    const icon = typeof wallet.icon === 'string' && wallet.icon.startsWith('data:image/') ? Object.assign(document.createElement('img'), { src: wallet.icon, alt: '' }) : Object.assign(document.createElement('span'), { className: 'wallet-icon', textContent: wallet.name.charAt(0) });
    const text = document.createElement('span');
    text.textContent = wallet.name;
    const go = Object.assign(document.createElement('span'), { className: 'go', textContent: '›' });
    button.append(icon, text, go);
    button.addEventListener('click', () => signInWithWallet(wallet, button));
    list.append(button);
  }
}

async function signInWithWallet(wallet, button) {
  $('#wallet-error').textContent = '';
  try {
    const result = await busy(button, () => walletSignIn(wallet));
    if (result.signedIn) {
      await afterSignIn();
      return;
    }
    const pending = { rewardAddress: result.rewardAddress, label: wallet.name, key: walletKey(wallet) };
    rememberPendingWallet(pending);
    showPending(pending);
    show('no-account');
  } catch (error) {
    $('#wallet-error').textContent = messageOf(error);
  }
}

$('#attach').addEventListener('click', async () => {
  const pending = pendingWallet();
  const wallet = pending?.key ? window.cardano?.[pending.key] : undefined;
  $('#attach-error').textContent = '';
  if (!wallet) {
    $('#attach-error').textContent = 'That wallet is not available in this browser any more. You can attach it from your profile later.';
    return;
  }
  try {
    const attached = await busy($('#attach'), () => attachWallet(wallet));
    if (!attached.wallet.stakeAccounts.some((s) => s.rewardAddress === pending.rewardAddress)) {
      $('#attach-error').textContent = 'The wallet signed with a different account than before. Attach it from your profile instead.';
      return;
    }
    forgetPendingWallet();
    location.assign('/profile?attached=1');
  } catch (error) {
    $('#attach-error').textContent = messageOf(error);
  }
});

$('#skip-attach').addEventListener('click', () => {
  forgetPendingWallet();
  location.assign('/profile');
});

// --- start --------------------------------------------------------------------------------

async function start() {
  renderWallets();
  fetch('/dev/inbox', { method: 'GET' }).then((res) => { $('#dev-inbox').hidden = !res.ok; }).catch(() => {});
  googleConfig()
    .then(({ configured }) => {
      if (configured) return;
      $('#google').removeAttribute('href');
      $('#google').setAttribute('aria-disabled', 'true');
      $('#google').style.cssText = 'opacity:.5;pointer-events:none';
      $('#google-off').hidden = false;
    })
    .catch(() => {});

  // Back from Google: an error to show, or the second step's ticket in the fragment.
  const params = new URLSearchParams(location.search);
  const googleError = googleErrorMessage(params.get('error'));
  const fragment = new URLSearchParams(location.hash.slice(1));
  if (params.has('error') || fragment.has('totp')) history.replaceState(null, '', '/signin');
  if (googleError) pageError(googleError);
  if (/^[A-Za-z0-9_-]{20,100}$/.test(fragment.get('totp') ?? '')) {
    await afterStep({ signedIn: false, needs: 'totp', ticket: fragment.get('totp') });
    return;
  }

  try {
    const session = await currentSession();
    if (session.signedIn) {
      await afterSignIn();
      return;
    }
  } catch {
    // not signed in, or the server is unreachable: show the form
  }
  show('choose');
  if (location.hash === '#wallet') $('#wallet').scrollIntoView({ block: 'center' });
}

start();
