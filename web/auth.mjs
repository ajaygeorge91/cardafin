// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Signing in, as the pages use it. Each step is one function, so the pages
// stay about layout and this stays testable (auth.test.mjs).
//
// The wallet half asks the server for a challenge, has the wallet sign it
// (CIP-30 signData, by the wallet's own stake key — the key never leaves the
// wallet), and hands the signature back.

import { api } from './api.mjs';
import { signChallenge } from './login.mjs';
import { addressFromHex, rewardAddressFromHex } from './bech32.mjs';
import { enableWallet } from './wallet.mjs';

/** Where a wallet waiting to be attached is remembered across the sign-up steps. */
const PENDING_KEY = 'cardafin:pending-wallet';

export const currentSession = () => api('/v1/sessions/current');
export const myProfile = () => api('/v1/profiles/me');
export const startEmail = (email) => api('/v1/sessions/email/start', { method: 'POST', body: { email } });
export const verifyEmail = (email, code) => api('/v1/sessions/email/verify', { method: 'POST', body: { email, code } });
export const checkUsername = (username) => api(`/v1/profiles/username/check?username=${encodeURIComponent(username)}`);
export const claimUsername = (username) => api('/v1/profiles/username', { method: 'POST', body: { username } });
export const setDisplayName = (displayName) => api('/v1/profiles/me', { method: 'POST', body: { displayName } });
export const signOut = () => api('/v1/sessions/signout', { method: 'POST', body: {} });
export const signOutEverywhere = () => api('/v1/sessions/signout-everywhere', { method: 'POST', body: {} });
export const unlinkWallet = (rewardAddress) => api('/v1/sessions/unlink', { method: 'POST', body: { kind: 'wallet', rewardAddress } });

// --- sign-in methods: password, authenticator app, Google, more emails ----------------------

/** `{ signedIn: true, … }`, or `{ signedIn: false, needs: 'totp', ticket }` when the authenticator app is on. */
export const passwordSignIn = (email, password) => api('/v1/sessions/password', { method: 'POST', body: { email, password } });
/** The second step: the ticket from the first, and a code from the app or a recovery code. */
export const finishTotp = (ticket, code) => api('/v1/sessions/totp', { method: 'POST', body: { ticket, code } });
export const signInMethods = () => api('/v1/sessions/methods');
export const setPassword = (password, currentPassword) =>
  api('/v1/sessions/password/set', { method: 'POST', body: { password, ...(currentPassword ? { currentPassword } : {}) } });
export const removePassword = () => api('/v1/sessions/password/remove', { method: 'POST', body: {} });
export const totpSetup = () => api('/v1/sessions/totp/setup', { method: 'POST', body: {} });
export const totpEnable = (code) => api('/v1/sessions/totp/enable', { method: 'POST', body: { code } });
export const totpDisable = (code) => api('/v1/sessions/totp/disable', { method: 'POST', body: { code } });
export const startEmailLink = (email) => api('/v1/sessions/link/email/start', { method: 'POST', body: { email } });
export const verifyEmailLink = (email, code, replace) =>
  api('/v1/sessions/link/email/verify', { method: 'POST', body: { email, code, ...(replace ? { replace } : {}) } });
export const unlinkEmail = (email) => api('/v1/sessions/unlink', { method: 'POST', body: { kind: 'email', email } });
export const unlinkGoogle = () => api('/v1/sessions/unlink', { method: 'POST', body: { kind: 'google' } });
/** `{ configured }`: whether this server has Google sign-in set up. */
export const googleConfig = () => api('/v1/sessions/google');
/** Where "Continue with Google" goes: a browser navigation, not a fetch. */
export const googleStartUrl = (mode = 'signin') => `/v1/sessions/google/start?mode=${mode === 'link' ? 'link' : 'signin'}`;
export const sessionList = () => api('/v1/sessions/list');
export const revokeSession = (id) => api('/v1/sessions/revoke', { method: 'POST', body: { id } });
export const signOutOthers = () => api('/v1/sessions/signout-others', { method: 'POST', body: {} });
export const changeUsername = (username) => api('/v1/profiles/username/change', { method: 'POST', body: { username } });

/** What `?error=` from the Google round trip means, for a person. */
export function googleErrorMessage(reason) {
  return {
    'google-cancelled': 'Google sign-in was cancelled.',
    'google-expired': 'That Google sign-in expired or was started in another browser. Try again.',
    'google-linked-elsewhere': 'That Google account is already on another profile.',
    'google-email-unverified': 'Google has not verified that email address, so it cannot sign you in.',
    'signin-first': 'Sign in first, then connect Google.',
    'google-failed': 'Google sign-in did not work. Try again.',
  }[reason] ?? null;
}

/** "Chrome on macOS" from a User-Agent; "Unknown browser" when it says nothing useful. */
export function describeUserAgent(ua) {
  const text = String(ua ?? '');
  if (!text) return 'Unknown browser';
  if (/cardafin/i.test(text)) return 'cardafin app';
  const browser = /Edg\//.test(text) ? 'Edge'
    : /OPR\/|Opera/.test(text) ? 'Opera'
    : /Firefox\//.test(text) ? 'Firefox'
    : /Chrome\/|CriOS\//.test(text) ? 'Chrome'
    : /Safari\//.test(text) ? 'Safari'
    : /node|undici|curl/i.test(text) ? 'Script'
    : 'Browser';
  const os = /iPhone/.test(text) ? 'iPhone'
    : /iPad/.test(text) ? 'iPad'
    : /Android/.test(text) ? 'Android'
    : /Mac OS X|Macintosh/.test(text) ? 'macOS'
    : /Windows/.test(text) ? 'Windows'
    : /Linux/.test(text) ? 'Linux'
    : '';
  return os ? `${browser} on ${os}` : browser;
}

/** The server's network, to stop a wrong-network wallet before it signs. */
export async function serverNetwork() {
  return (await api('/v1/health')).network;
}

/** CIP-30 networks: 1 is mainnet, anything else a testnet. */
export function sameNetwork(network, networkId) {
  return (network === 'Mainnet') === (networkId === 1);
}

/**
 * Connect a wallet and have it sign a fresh challenge for `purpose`
 * ("login" or "link"). Throws an Error with a message fit for a person.
 */
export async function walletProof(wallet, purpose, { network, domain = globalThis.location?.host ?? '' } = {}) {
  const connected = await enableWallet(wallet);
  const expected = network ?? (await serverNetwork());
  if (!sameNetwork(expected, connected.networkId)) {
    throw new Error(`This wallet is on ${connected.networkId === 1 ? 'Mainnet' : 'a testnet'}, and cardafin here runs on ${expected}. Switch the wallet's network and try again.`);
  }
  const challenge = await api('/v1/identity/challenge', { method: 'POST', body: { domain, purpose } });
  let signed;
  try {
    signed = await signChallenge(connected.api, challenge);
  } catch (error) {
    if (error?.code === 3 || error?.code === -3) throw new Error('You declined in the wallet, so nothing was signed.');
    throw new Error(error?.info ?? error?.message ?? 'The wallet could not sign.');
  }
  return {
    nonce: challenge.nonce,
    domain,
    signature: { signature: signed.signature, key: signed.key },
    label: String(wallet.name ?? '').slice(0, 40),
  };
}

/** Sign in with a wallet. `{ signedIn: true, … }`, or `{ signedIn: false, reason: 'no-account', rewardAddress }`. */
export async function walletSignIn(wallet, options) {
  const proof = await walletProof(wallet, 'login', options);
  return api('/v1/sessions/wallet', { method: 'POST', body: proof });
}

/** Attach a wallet to the signed-in profile. Returns the updated account. */
export async function linkWallet(wallet, options) {
  const proof = await walletProof(wallet, 'link', options);
  return (await api('/v1/sessions/link/wallet', { method: 'POST', body: proof })).account;
}

/**
 * The account public key, if the wallet will share it (CIP-104 style, under
 * `experimental`). `undefined` if it cannot or the person says no — the
 * profile then works from the stake address alone.
 */
export async function accountKeyOf(api) {
  if (typeof api?.experimental?.getAccountPub !== 'function') return undefined;
  try {
    const publicKeyHex = await api.experimental.getAccountPub();
    const index = typeof api.experimental.getAccountIndex === 'function' ? await api.experimental.getAccountIndex() : undefined;
    return /^[0-9a-f]{128}$/i.test(publicKeyHex) ? { publicKeyHex, index } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Every account key the wallet will share at once (the test wallet's
 * `experimental.getAccountPubs`), or the active account's alone, or none.
 * Each `{ index?, publicKeyHex }`.
 */
export async function accountKeysOf(api) {
  if (typeof api?.experimental?.getAccountPubs === 'function') {
    try {
      const list = await api.experimental.getAccountPubs();
      const keys = (Array.isArray(list) ? list : [])
        .filter((k) => /^[0-9a-f]{128}$/i.test(k?.publicKeyHex ?? ''))
        .map((k) => ({ publicKeyHex: k.publicKeyHex, ...(Number.isInteger(k.index) ? { index: k.index } : {}) }));
      if (keys.length) return keys;
    } catch {
      // declined, or not supported after all: try the one account
    }
  }
  const one = await accountKeyOf(api);
  return one ? [{ publicKeyHex: one.publicKeyHex, ...(Number.isInteger(one.index) ? { index: one.index } : {}) }] : [];
}

/**
 * Attach a wallet, the whole way: connect (asking, in the same window, for
 * its account keys), sign a "link" message with the active account, and
 * send every account key it shared. cardafin lists the used accounts and
 * offers the next one; they land in the wallet already holding any of
 * them, or a new one. Returns `{ wallet, listed, available }`.
 */
export async function attachWallet(wallet, options = {}) {
  const connected = await enableWallet(wallet, { accountKeys: true });
  const proof = await walletProof(wallet, 'link', options);
  await api('/v1/sessions/link/wallet', { method: 'POST', body: proof });
  const [rewardHex] = await connected.api.getRewardAddresses();
  const rewardAddress = rewardAddressFromHex(rewardHex);
  const accounts = await accountKeysOf(connected.api);
  // A wallet that holds several (the test wallet does) may say which one this is.
  const own = typeof connected.api.experimental?.getWalletName === 'function' ? await connected.api.experimental.getWalletName().catch(() => null) : null;
  return api('/v1/accounts/wallets/connect', {
    method: 'POST',
    body: {
      rewardAddress,
      walletName: String(own || wallet.name || 'Wallet').slice(0, 40),
      walletApp: String(wallet.name || 'Wallet').slice(0, 40),
      accounts,
    },
  });
}

/**
 * Ask a wallet already on the profile for its account keys again — to give
 * a linked account its key, or find accounts added since. `rewardAddress`
 * is an account of this wallet that signs in (linked).
 */
export async function refreshFromWallet(wallet, { rewardAddress }) {
  const connected = await enableWallet(wallet, { accountKeys: true });
  const accounts = await accountKeysOf(connected.api);
  if (!accounts.length) throw new Error('The wallet did not share any account keys.');
  return api('/v1/accounts/wallets/connect', {
    method: 'POST',
    body: { rewardAddress, walletApp: String(wallet.name || 'Wallet').slice(0, 40), accounts },
  });
}

/**
 * Prove an account on the profile is yours: the wallet, switched to that
 * account, signs a "link" message with its stake key. From then on it
 * counts as yours, and it can sign you in.
 */
export async function proveAccount(wallet, rewardAddress, options) {
  const connected = await enableWallet(wallet);
  const [rewardHex] = await connected.api.getRewardAddresses();
  if (rewardAddressFromHex(rewardHex) !== rewardAddress) {
    throw new Error('Your wallet is on a different account. Switch it to this account (the same stake address), then try again.');
  }
  await linkWallet(wallet, options);
}

/** A pasted account key (acct_xvk1…, xpub1… or hex): its account gains the key, or it is watched on its own. */
export const pasteAccountKey = (key, { accountIndex, walletName } = {}) =>
  api('/v1/accounts/keys', {
    method: 'POST',
    body: { key, ...(Number.isInteger(accountIndex) ? { accountIndex } : {}), ...(walletName ? { walletName } : {}) },
  });

export const myWallets = () => api('/v1/accounts/wallets');
export const walletView = (id) => api(`/v1/accounts/wallet?id=${encodeURIComponent(id)}`);
export const trackedAddresses = () => api('/v1/accounts/tracked');
/** How many addresses to track per chain: `{ external, internal, enterprise, enterpriseInternal }`, each 0–200. */
export const setTracking = (rewardAddress, track) => api('/v1/accounts/settings', { method: 'POST', body: { rewardAddress, track } });
export const renameWallet = (id, name) => api('/v1/accounts/wallet/rename', { method: 'POST', body: { id, name } });
/** Simple or Advanced, for one wallet. */
export const setWalletMode = (id, advanced) => api('/v1/accounts/wallet/mode', { method: 'POST', body: { id, advanced } });
export const setWalletKind = (id, kind, label) => api('/v1/accounts/wallet/kind', { method: 'POST', body: { id, kind, ...(label ? { label } : {}) } });
export const activateAccount = (rewardAddress) => api('/v1/accounts/stake-accounts/activate', { method: 'POST', body: { rewardAddress } });
export const forgetAccountKey = (rewardAddress) => api('/v1/accounts/stake-accounts/forget-key', { method: 'POST', body: { rewardAddress } });

/** Take a stake account off the profile. One that signs in is unlinked first, which ends the sessions it opened. */
export async function removeStakeAccount(rewardAddress, { linked }) {
  if (linked) await unlinkWallet(rewardAddress);
  return api('/v1/accounts/stake-accounts/remove', { method: 'POST', body: { rewardAddress } });
}
export const pools = () => api('/v1/accounts/pools');

/** Move a stake account to `poolId` (or stop, with null): the stake key signs a proof first. */
export async function delegateTo(wallet, rewardAddress, poolId, options) {
  const connected = await enableWallet(wallet);
  const [rewardHex] = await connected.api.getRewardAddresses();
  if (rewardAddressFromHex(rewardHex) !== rewardAddress) {
    throw new Error('Your wallet is on a different account. Switch it to the account with this stake address, then try again.');
  }
  const proof = await walletProof(wallet, 'proof-of-holding', options);
  return api('/v1/accounts/delegation', { method: 'POST', body: { rewardAddress, poolId, nonce: proof.nonce, domain: proof.domain, signature: proof.signature } });
}

const ADA_FORMAT = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Lovelace (string or bigint) → "1,234.50". */
export function formatAda(lovelace) {
  const n = BigInt(lovelace ?? 0);
  const whole = n / 1_000_000n;
  const cents = (n % 1_000_000n) / 10_000n;
  return ADA_FORMAT.format(Number(whole) + Number(cents) / 100);
}

/** A token quantity with its decimals: "1250000000", 6 → "1,250". */
export function formatQuantity(quantity, decimals = 0) {
  const n = BigInt(quantity ?? 0);
  if (!decimals) return n.toLocaleString('en-US');
  const scale = 10n ** BigInt(decimals);
  const whole = (n / scale).toLocaleString('en-US');
  const frac = (n % scale).toString().padStart(decimals, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : whole;
}

/** Remember a wallet that tried to sign in before its profile existed. */
export function rememberPendingWallet(pending, storage = globalThis.sessionStorage) {
  storage?.setItem(PENDING_KEY, JSON.stringify(pending));
}

export function pendingWallet(storage = globalThis.sessionStorage) {
  try {
    return JSON.parse(storage?.getItem(PENDING_KEY) ?? 'null');
  } catch {
    return null;
  }
}

export function forgetPendingWallet(storage = globalThis.sessionStorage) {
  storage?.removeItem(PENDING_KEY);
}

/** "stake_test1uqxyz…abcdef" for display. */
export function shortAddress(address, head = 14, tail = 6) {
  return address && address.length > head + tail + 1 ? `${address.slice(0, head)}…${address.slice(-tail)}` : address ?? '';
}

/** The same rules as core/username.ts, for instant feedback. The server has the last word. */
export function usernameRules(value) {
  const name = value.trim().toLowerCase();
  return {
    length: name.length >= 3 && name.length <= 30,
    characters: /^[a-z0-9_]*$/.test(name) && name.length > 0,
    start: /^[a-z]/.test(name),
    underscores: name.length > 0 && !/__/.test(name) && !/_$/.test(name),
  };
}

// --- payments --------------------------------------------------------------------------------

export const searchPayees = (q) => api(`/v1/accounts/payees?q=${encodeURIComponent(q)}`);
export const receiving = () => api('/v1/accounts/receiving');
export const saveReceiving = (patch) => api('/v1/accounts/receiving', { method: 'POST', body: patch });
/** A fresh one-time inbox address, for you to share. Never handed out again. */
export const oneTimeAddress = () => api('/v1/accounts/receiving/address', { method: 'POST', body: {} });
/** Start a payment: `{ id, status: 'open', txHex, summary, expiresAt }`. Someone who cannot receive is refused. */
export const quotePayment = (body) => api('/v1/accounts/send/quote', { method: 'POST', body });
export const cancelPayment = (id) => api('/v1/accounts/send/cancel', { method: 'POST', body: { id } });
export const paymentActivity = () => api('/v1/accounts/activity');
export const quoteMove = (fromAccount, toAccount) => api('/v1/accounts/move', { method: 'POST', body: { fromAccount, toAccount } });

/**
 * Have the wallet sign a transaction cardafin built (CIP-30 signTx) and
 * submit it. Returns `{ txHash }`. Throws an Error with a message fit for a person.
 */
export async function signAndSubmit(wallet, { id, txHex }, submitPath = '/v1/accounts/send/submit') {
  const connected = await enableWallet(wallet);
  let witnessSetHex;
  try {
    witnessSetHex = await connected.api.signTx(txHex, false);
  } catch (error) {
    if (error?.code === 2) throw new Error('You declined in the wallet, so nothing was sent.');
    if (error?.code === 1) throw new Error('Your wallet cannot sign for this account. Switch it to the wallet this account belongs to, then try again.');
    throw new Error(error?.info ?? error?.message ?? 'The wallet could not sign.');
  }
  return api(submitPath, { method: 'POST', body: { id, witnessSetHex } });
}

/** Submit signatures made elsewhere (a witness set, or the whole signed transaction). */
export const submitSigned = (id, witnessSetHex, submitPath = '/v1/accounts/send/submit') => api(submitPath, { method: 'POST', body: { id, witnessSetHex } });

/** Whole units ("12.5") of an asset with `decimals` → its smallest unit as a string ("12500000"). */
export function toSmallest(text, decimals) {
  const clean = String(text ?? '').trim().replace(/,/g, '');
  if (!/^\d*(\.\d*)?$/.test(clean) || clean === '' || clean === '.') return null;
  const [whole, frac = ''] = clean.split('.');
  if (frac.length > decimals) return null;
  const n = BigInt(whole || '0') * 10n ** BigInt(decimals) + BigInt((frac + '0'.repeat(decimals)).slice(0, decimals) || '0');
  return n.toString();
}

export const accountCoins = (rewardAddress, changeAddress) => api(`/v1/accounts/coins?rewardAddress=${encodeURIComponent(rewardAddress)}${changeAddress ? `&changeAddress=${encodeURIComponent(changeAddress)}` : ''}`);

/**
 * An address of the wallet's current account, as the wallet gives it
 * (CIP-30 getChangeAddress), for an account cardafin has no key for.
 */
export async function walletAddressOf(wallet) {
  const connected = await enableWallet(wallet);
  return addressFromHex(await connected.api.getChangeAddress());
}

/** An address to share for money into `rewardAddress`; asks the wallet for one if cardafin knows none. */
export async function addressToReceive(rewardAddress, wallet) {
  try {
    return await api('/v1/accounts/receiving/address', { method: 'POST', body: rewardAddress ? { rewardAddress } : {} });
  } catch (error) {
    if (error?.details?.reason !== 'need-wallet-address' || !wallet) throw error;
    const walletAddress = await walletAddressOf(wallet);
    return api('/v1/accounts/receiving/address', { method: 'POST', body: { ...(rewardAddress ? { rewardAddress } : {}), walletAddress } });
  }
}
