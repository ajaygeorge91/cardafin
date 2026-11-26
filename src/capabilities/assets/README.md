# assets

Your own tokens and NFTs: minted — and burned — from your own wallet, under a policy only your
key can use. cardafin builds the transaction; the person's wallet shows what it mints and signs
it. No key of cardafin's is involved.

## Status

Built: tokens (name, ticker, decimals, amount, description; an open or a fixed supply), NFTs
(one of a kind, a picture — drawn from the name when none is given — and a policy that locks an
hour after it is made), minting more, burning, and the list of what you made. The page is
`/tokens` (from Wallets → "Make a token"). Runs against the test network in development, which
checks every mint as the ledger would. Decisions still open are in
`web/drafts/tokens-plan.html`.

Not here yet, and in the brief below: policy composition beyond one key (multisig),
CIP-68 reference tokens, registering a token with the Cardano Token Registry (CIP-26), and the
operator API's policy store.

## How a mint is made

1. **The policy** — a native script locked to a payment key of the account that pays: the key
   at `m/1852'/1815'/a'/0/0` when the account key is known, else the key of an address it
   uses. `sig` alone is **open** (mint more and burn while you keep the wallet);
   `all [sig, before slot]` is **fixed** (nothing can be minted or burned after that slot,
   ever). The policy id is blake2b-224 of `0x00 ‖ script CBOR` (`core/tx.ts` `policyIdOf`).
2. **The metadata** — CIP-25 (label 721, version 1.0): `{ policy: { name: { name, description,
   image, mediaType, ticker, decimals } } }`, strings over 64 bytes split into lists. Ticker and
   decimals are not CIP-25 fields: wallets take a fungible token's from the Token Registry
   (CIP-26), so put there too for other wallets to show them.
3. **The transaction** (`core/tx-build.ts`) — the mint (a burn is negative), the script in the
   witness set, the metadata's hash in the body and its bytes at the end, the policy key as a
   required signer, a time limit (two hours, or the lock if sooner — a `before` clause only
   passes when the transaction's `ttl` is set and no later than the lock), exact fee and
   min-ADA. The new tokens go to the account's next receive address.
4. **Signing and submitting** — the wallet signs (CIP-30 `signTx`); cardafin adds the script
   and metadata back around the witnesses and submits through `TxSubmitter`. Unsigned mints
   expire after 15 minutes; at most 5 wait at once.
5. **Keeping the script** — `token_policies`: the script is the only way to ever mint or burn
   under that policy again.

It pays through the `AccountFunds` port (`ports/funds.ts`), implemented by `accounts`: this
module never learns how wallets are kept.

## Routes

| Route | Access | |
|---|---|---|
| `GET /v1/assets/mine` | session | what you made: supply (minted less burned), mints, burns, whether the policy is open |
| `POST /v1/assets/mint` | session | `{ payFrom, kind: token \| nft, name, quantity, ticker?, decimals?, description?, image?, policy: { id } \| { lockAfter: ms \| null }, changeAddress? }` → the transaction to sign |
| `POST /v1/assets/burn` | session | `{ unit, quantity, payFrom, changeAddress? }` → the transaction to sign |
| `POST /v1/assets/submit` | session | `{ id, witnessSetHex }` → `{ txHash, unit }` |
| `POST /v1/assets/cancel` | session | `{ id }` |
| `GET /v1/assets/fingerprint?unit=` | public | `{ unit, fingerprint }` (CIP-14) |

## Tests

`test-wallet/test/mint.test.mjs` — a token, more of it, a burn, an NFT and a locked policy,
signed by the test wallet's real keys and checked by the test network. `src/core/tx.test.ts`
(encoding, scripts), `interop/tx.interop.mjs` (policy id, metadata hash, transaction id and fee
against CML), `web/tokens.test.mjs`, and `e2e/tokens.e2e.mjs` in a browser.

## Cost

Fees are not the dominant cost — **min-ADA** is: every output holding tokens carries about
1.2 ₳ that stays with the tokens (in your account). An NFT's picture in the metadata costs
fee bytes: an `ipfs://` link is cheapest.

## The boundary, still

Minting a CIP-68 reference/user token pair works under a native script; *updating* the
reference datum afterwards needs a Plutus validator. Not built here.

See `../README.md` for the rules every module keeps.
