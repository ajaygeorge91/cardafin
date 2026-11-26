# Testing cardafin

Everything here runs on one machine with no keys, no Blockfrost project and
no network. A real testnet or mainnet is for later, outside this setup; the
point of this setup is that by then the code has already been checked
against something realistic.

## What stands in for what

| In production | In the test setup | How close it is |
|---|---|---|
| Cardano node, Blockfrost | `MemoryLedger` (`src/adapters/memory`) | real planning, fees, min-ADA and time locks; imaginary UTxOs |
| Postgres | SQLite (`node:sqlite`) in tests and the console; a real throwaway Postgres 16 in `npm run test:postgres` | one contract suite runs on both |
| An email provider | the test inbox (`/inbox` in the console); a local SMTP server in `test:interop` and `smoke:serve` | the real SMTP adapter, over the real protocol |
| Key custody (`LucidKeys`) | `MemoryKeys` | deterministic fake derivation; nothing real is derived |
| A browser wallet (Lace, Eternl, …) | the **Cardafin Web Wallet** extension (`test-wallet/`) with ten test wallets | real CIP-30, CIP-8 and CIP-1852 derivation; byte-identical to Emurgo's library and CML |
| A chain indexer (accounts, stake, assets) | the **test network** (`src/adapters/testnet/`), seeded with the ten wallets' funds and two weeks of history; harness at `/testnet`, explorer at `/explorer` | the same read ports a real-network adapter implements |
| The person signing | you, in the wallet's approval window, or Playwright clicking it | the same windows either way |

Wallet login touches no chain at all: it is a signature over a server-issued
message. So it behaves identically against the memory ledger and against
Preview, and what passes here is what runs outside.

## The layers

Each layer adds something the one before cannot check.

**1. Unit tests — `npm test`.** 538 tests, offline, nothing installed (no
`node_modules`). Each module runs on its own too:

```sh
node --experimental-strip-types --test 'src/capabilities/identity/*.test.ts'   # identity
node --test 'test-wallet/test/*.test.mjs'                                      # web wallet
node --test 'web/*.test.mjs'                                                   # browser code, fake DOM
node --experimental-strip-types --test 'src/core/*.test.ts'                    # core (CBOR, BLAKE2b, …)
```

The crypto is checked against published vectors (RFC 7693, RFC 8032, RFC
8949 Appendix A, BIP-173) and against `node:crypto`, byte for byte.

**2. The HTTP surface — `npm run console:probe`.** Starts the dev server in
process and calls every route. Since identity is built, it also signs in for
real — a challenge, signed by a throwaway key, verified, then the same
signature replayed and refused.

**3. Interop — `npm run test:interop`** (needs `npm ci`). The one check
against code we did not write: Emurgo's cardano-message-signing, which browser
wallets use, and CML.
- signatures made by that library, with seed and BIP32-extended keys, log in
  to cardafin;
- the web wallet's `signData` output is byte-for-byte the library's;
- the web wallet's addresses and cardafin's BLAKE2b agree with CML.

`src/capabilities/identity/fixtures.ts` keeps one such signature (public parts
only), so layer 1 checks it too without `node_modules`.

**4. End to end — `npm run test:e2e`** (needs Playwright). Chromium starts
with the web wallet loaded as an extension, and the tests click through
first sign-in with no key, bringing your own key, rejecting, closing the
window, a Mainnet wallet against a Preview server, the product page's sign-in
and sign-out, and a replay from the page. `install.e2e.mjs` checks that
`npm run wallet:install` survives a plain restart. Screenshots go to
`e2e/artifacts/`.
`E2E_HEADED=1` shows the browser.

If Playwright is missing: `npm i --no-save playwright && npx playwright install chromium`.

**Databases — `npm run test:postgres`.** The same storage contracts that run
on SQLite in layer 1 (the database adapter, the sessions stores, the profile
store), on a real Postgres that the script starts inside `.data/`, on a
private socket, and deletes afterwards.

**The production server — `npm run smoke:serve`.** `src/http/server.ts` with
its real adapters — Postgres, SMTP (a local catcher), the public website —
through one email sign-up, over HTTP.

**Wallet management, in the browser — `e2e/wallets.e2e.mjs`.** Frank's deep
funds found and brought into view; a deep scan; Erin's four stake accounts
added one by one from the extension, the gap edges, and a pool change signed
by the stake key; the harness page funding an address the profile then shows;
a single-key wallet seen from its stake address alone.

**5. By hand — `npm run console`.** Install the web wallet into your Chrome
once (`npm run wallet:install`, see `test-wallet/README.md`), open
http://localhost:8787/ and create a profile: the code arrives in the test
inbox at http://localhost:8787/inbox. The test network's harness — wallets, pools, *Send
funds*, *Next epoch* — is at http://localhost:8787/testnet.

## Taking it outside

- **A real wallet.** `npm run console`, then sign in with Lace or Eternl set
  to a testnet instead of the web wallet. Nothing in cardafin changes: the
  web wallet speaks the same CIP-30. One thing is unconfirmed until then:
  that each real wallet agrees to `signData` with its **stake** address,
  which CIP-30 allows and the identity module requires.
- **The real server.** `npm run serve` needs `.env` (Blockfrost project,
  mnemonic, `CARDAFIN_API_KEYS`). Its `/v1` routes need a bearer key, so a
  browser reaches them through your own backend, not directly; the dev
  console adds its key for you, the real server does not.
- **Several server processes** need a shared challenge store behind
  `ports/challenges.ts`; the in-memory one is per process.
