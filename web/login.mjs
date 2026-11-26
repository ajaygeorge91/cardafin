// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The browser half of wallet login: CIP-30 in, a DataSignature out.
//
// The browser never builds the message it signs. `POST /v1/identity/challenge`
// returns both the challenge and the exact `message` string to sign, and this
// signs that verbatim. Otherwise the server has to recompose it
// byte-identically to verify — same field order, separators, line endings —
// and the first drift fails every signature with nothing to debug.
//
// CIP-30 does not hash the payload and uses no external_aad: the bytes go in
// as they are, hex-encoded. Do not add a hash step here.

/** utf-8 text -> lowercase hex, which is how CIP-30 wants its payload. */
export function toHexUtf8(text) {
  return Array.from(new TextEncoder().encode(text), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function fromHexUtf8(hex) {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return new TextDecoder().decode(bytes);
}

/**
 * The host the person sees in their address bar. The challenge is bound to
 * it, and the wallet shows it to them in the message they sign.
 */
export function currentDomain() {
  return globalThis.location?.host ?? '';
}

/** An error answer (a 501 from an unbuilt route, say) is returned, not thrown. */
export async function requestChallenge(call, { purpose = 'login', domain = currentDomain() } = {}) {
  const res = await call('/v1/identity/challenge', {
    method: 'POST',
    body: JSON.stringify({ domain, purpose }),
  });
  return res;
}

/**
 * Sign with the wallet's stake credential. `getRewardAddresses()` returns
 * hex, and signData wants that same hex, so nothing is decoded here.
 */
export async function signChallenge(api, challenge) {
  if (typeof challenge?.message !== 'string' || challenge.message === '') {
    throw new Error('the challenge carried no message to sign');
  }
  const rewardAddresses = await api.getRewardAddresses();
  const rewardAddress = rewardAddresses?.[0];
  if (!rewardAddress) {
    throw new Error('this wallet exposes no reward address, so it cannot sign a login');
  }

  const signed = await api.signData(rewardAddress, toHexUtf8(challenge.message));
  if (typeof signed?.signature !== 'string' || typeof signed?.key !== 'string') {
    throw new Error('the wallet returned something that is not a CIP-30 DataSignature');
  }
  return { rewardAddress, signature: signed.signature, key: signed.key };
}

/** Hand the signature back for verification. `nonce` ties it to the challenge. */
export async function verifySignature(call, { nonce, domain = currentDomain(), signature, key }) {
  return call('/v1/identity/verify', {
    method: 'POST',
    body: JSON.stringify({ nonce, domain, signature: { signature, key } }),
  });
}

/**
 * The flow as a list of `{ step, ok, detail }`, failed step included, so the
 * console can show how far it got rather than only that it stopped. When it
 * gets all the way, the last step also carries `identity`: what the server
 * verified (the stake address, the network, the purpose).
 */
export async function runLogin({ call, api, domain = currentDomain(), onStep = () => {} }) {
  const steps = [];
  const record = (step, ok, detail) => {
    const entry = { step, ok, detail };
    steps.push(entry);
    onStep(entry);
    return entry;
  };

  const challengeRes = await requestChallenge(call, { domain });
  if (!challengeRes.ok) {
    record('request challenge', false, describe(challengeRes));
    return steps;
  }
  const challenge = challengeRes.body;
  record('request challenge', true, `nonce ${String(challenge.nonce).slice(0, 12)}…`);

  let signed;
  try {
    signed = await signChallenge(api, challenge);
  } catch (error) {
    record('sign with wallet', false, describeWalletError(error));
    return steps;
  }
  record('sign with wallet', true, `${signed.rewardAddress.slice(0, 16)}…`);

  const verified = await verifySignature(call, { nonce: challenge.nonce, domain, ...signed });
  if (verified.ok) {
    const identity = verified.body;
    const entry = { step: 'verify on the server', ok: true, detail: `signed in as ${identity.rewardAddress}`, identity };
    steps.push(entry);
    onStep(entry);
  } else {
    record('verify on the server', false, describe(verified));
  }
  return steps;
}

/**
 * A wallet's refusal in words. CIP-30 errors are `{ code, info }` objects,
 * not Errors: DataSignError 3 is "the person said no", APIError -3 is
 * "refused", and `info` says the rest.
 */
export function describeWalletError(error) {
  if (error?.code === 3 || error?.code === -3) {
    return 'you declined in the wallet, so nothing was signed';
  }
  return error?.info ?? error?.message ?? String(error);
}

/**
 * Stop a wrong-network login before anything is signed. The server closes
 * cross-network replay properly, but "your wallet is on the wrong network"
 * is a better error than "invalid signature". CIP-30 network ids: 1 is
 * mainnet, anything else a testnet.
 */
export function networkMismatch(serverNetwork, networkId) {
  const walletMainnet = networkId === 1;
  const serverMainnet = serverNetwork === 'Mainnet';
  if (walletMainnet === serverMainnet) {
    return undefined;
  }
  return `cardafin here is on ${serverNetwork} and the wallet is on `
    + `${walletMainnet ? 'Mainnet' : 'a testnet'}. Switch the wallet's network before signing.`;
}

/** Render an error, naming the brief when the route is simply unwritten. */
export function describe(result) {
  const error = result.body?.error;
  if (!error) {
    return `${result.status}`;
  }
  if (error.code === 'NOT_IMPLEMENTED') {
    return `not built yet — see ${error.details?.readme ?? 'the capability README'}`;
  }
  return `${error.code}: ${error.message}`;
}
