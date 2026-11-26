# identity

CIP-8 / COSE_Sign1 verification: the server half of browser wallet login.

A CIP-30 wallet's `api.signData(rewardAddress, payload)` returns a `DataSignature` — a
COSE_Sign1 and a COSE_Key, both hex CBOR. This module turns that into a `VerifiedIdentity`,
or into a specific error. It implements `ports/identity.ts`, which `sessions` depends on and
nothing else does.

Pure and deterministic throughout: no network, no key, no npm.

## Scope

1. **A CBOR decoder** (`core/cbor.ts`) — the COSE subset only: unsigned ints, byte strings,
   text strings, arrays, maps, and the negative-int keys COSE headers use. Not a general
   decoder; reject anything outside the subset rather than guessing.
2. **BLAKE2b** (`core/blake2b.ts`) — `node:crypto` exposes `blake2b512` and nothing else, but
   Cardano hashes keys to **224 bits**. Hand-written, against the vectors in
   `src/fixtures/vectors.ts`.
3. **Ed25519 verification** — via `node:crypto.verify`, wrapping the raw 32-byte key from the
   COSE_Key as SPKI DER. No dependency.
4. **`verify()`** — decode COSE_Sign1, rebuild the `Sig_structure`, verify the signature,
   hash the public key and check it against the `address` in the protected header, then
   consume the challenge.
5. **The challenge lifecycle** behind `ports/challenges.ts` — issue, single-use consume, sweep.

## Status

Built. `npm run console:probe` signs in for real (challenge → throwaway key →
verify → replay refused), and `test-wallet/` is a CIP-30 wallet extension to
do it by hand. See `docs/TESTING.md`.

| File | What it is |
|---|---|
| `message.ts` | the text a person signs, composed from the stored challenge |
| `requests.ts` | closed request shapes for both routes |
| `cose.ts` | COSE_Sign1 + COSE_Key → parts, refusing anything off-shape |
| `ed25519.ts` | `node:crypto` verification of a raw 32-byte key |
| `verifier.ts` | `IdentityVerifier` (the port): decode, verify, consume, judge |
| `memory.ts` | `ChallengeStore` in process memory |
| `service.ts` | issue a challenge, verify a signature |
| `routes.ts`, `capability.ts` | the two routes |
| `testkit.ts` | a throwaway signer for tests, able to get each thing wrong |
| `fixtures.ts` | one login signed by Emurgo's library (public parts only) |

## The routes

**`POST /v1/identity/challenge`** — body `{ domain, purpose? }`, where `domain`
is the host the person sees (`"cardafin.example.com"`, `"localhost:8787"`)
and `purpose` is `login` (default), `link` or `proof-of-holding`. Answers
`{ nonce, domain, network, purpose, issuedAt, expiresAt, message }`; a
challenge lives five minutes.

`message` is composed here and signed verbatim by the browser — see
`web/login.mjs`. It is readable, since a person sees it in their wallet, and
carries the domain, network, purpose and nonce:

```
cardafin.example.com wants you to sign in with your Cardano wallet.

Signing proves you hold this wallet's key. It is not a transaction: it moves no funds and costs no fee.

Domain: cardafin.example.com
Network: Preview
Purpose: login
Nonce: <64 hex>
Issued At: 2026-11-20T12:00:00.000Z
Expires At: 2026-11-20T12:05:00.000Z
```

**`POST /v1/identity/verify`** — body `{ nonce, domain, signature: { signature, key } }`,
the `DataSignature` exactly as CIP-30 returned it. Answers the
`VerifiedIdentity` (`rewardAddress`, `publicKeyHex`, `network`, `nonce`,
`purpose`, `verifiedAt`) or an error:

| Code | Status | When |
|---|---|---|
| `INVALID_REQUEST` | 400 | body shape; `nonce` not the one signed |
| `WRONG_NETWORK` | 400 | the address or the challenge is for another network |
| `INVALID_SIGNATURE` | 401 | malformed COSE, wrong curve or algorithm, hashed or detached payload, bad signature, key not the address's, not a stake address, message not the challenge's |
| `UNKNOWN_CHALLENGE` | 401 | never issued, or already used |
| `WRONG_DOMAIN` | 401 | issued for another domain |
| `CHALLENGE_EXPIRED` | 401 | signed too late |

The domain comes from the caller in both requests: cardafin sits behind the
web app that serves the page, and that app holds the API key and knows its
own host. The check is that a signature for one domain never verifies for
another.

Stateless checks (decoding, signature, key ↔ address) run before the nonce
is consumed, so garbage never uses up a challenge; everything after consumes
it, so a challenge gets exactly one attempt.

## Two things that must be true, and must have tests

- **Replay is closed.** The same signature presented twice succeeds once. `consume` removes
  the nonce in the same step it returns it.
- **Cross-network replay is closed.** CIP-8 warns about it by name: a signature produced
  against a Preprod challenge must not verify on Mainnet. The network is in the challenge.

## Traps

- CIP-30 does **not** hash the payload and uses no `external_aad`. The bytes are signed as
  they are — do not add a hash step that the wallet did not take.
- Wallets bind to the **stake (reward)** address in the protected header. An `address` header
  in any other format is a verification failure, not a fallback to a payment address.
- The public key arrives in the COSE_**Key**, not inside the COSE_Sign1. Two separate CBOR
  blobs, both of which must be parsed.
- A COSE test vector is generated from an Ed25519 **private key**. Do not commit it. Fixtures
  hold `{ payload, publicKey, signature, expectedAddress }` and nothing else.

## Negative cases

tampered payload · wrong address in the header · unknown nonce · reused nonce · expired
challenge · wrong network · wrong domain · malformed CBOR · a COSE_Key with the wrong curve.

## Done when

`npm run check` passes with the tests you add under
`src/capabilities/identity/`, and `npm run console:probe` shows every `identity`
route answering 200 instead of 501.

To watch it work: `npm run console` and sign in with a wallet at
http://localhost:8787/signin.


See `../README.md` for the rules every module keeps.
