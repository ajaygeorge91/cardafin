# Changelog

Notable changes to cardafin. Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/);
versions follow [semantic versioning](https://semver.org/) once there is a
release. There is no release yet — `main` is the only thing to track.

## Unreleased

### Added

- **Cardafin Web Wallet** (was the Cardafin Test Wallet; still in `test-wallet/`, so installed
  copies keep their wallets): a cleaner popup with three tabs along the top — Wallet (the wallet
  and account in use, its addresses and account key, connected sites), All wallets (every wallet
  with its accounts: use, add an account, rename in place, remove one with a confirmation) and
  Settings (network, recent requests, version). Switch slides to All wallets with the wallet in
  use opened; Use slides back on the chosen account. Refusals show in the popup instead of
  nothing happening. Create a wallet (a new 24-word phrase, shown once and never again), import
  one, or add the ten test wallets. Import takes anything in one box and says what it found
  before you press: a recovery phrase however it was copied, a root key (`root_xsk`/`xprv`, every
  account), an account key (`acct_xsk`, that account), or any single signing key. The CIP-30
  provider is `window.cardano.cardafinweb`. There is no "remove every wallet" and no way to show
  a phrase again.
- Draft: **cardafin-local** — the first screen asks where to read the chain (Blockfrost key,
  Koios, everything on this computer with Mithril fast start, full history with db-sync, the
  test network, another cardafin-local); one executable with Docker optional, compose profiles,
  a desktop app or home-server app stores; SQLite by default, localhost only.

- **Move between your own accounts**: Send → "Between my accounts", any amount, to the other
  account's next receive address (`to: { account }` on `/v1/accounts/send/quote`).
- **Who can sign, shown before you try**: the Wallets page marks the accounts a wallet in this
  browser can sign for now (✍) and says which wallet it is on; Send and Make a token say, under
  "pay from", whether it can sign now or what to switch to. Asked of wallets that already let
  the site in, so no window opens. The test wallet now lists all its accounts' stake addresses
  (active first) in `getRewardAddresses`.
- **Sign another way**: copy the transaction to another wallet, device or tool, paste back its
  witness set or the whole signed transaction.
- Development only: "Add test ada" on the Wallets page tops an account up from the test
  network's faucet (`/testnet/api/fund` takes a `rewardAddress`).

- **Your own tokens (`assets`)** at `/tokens` (Wallets → "Make a token"): tokens and NFTs minted
  from your own wallet under a native-script policy locked to a key of your account — open
  (mint more, burn) or fixed after a moment you choose; NFTs lock an hour after minting and get
  a drawn picture when given none; mint more; burn; CIP-25 metadata; the list of what you made.
  Transactions can now carry a mint, a time limit, native scripts and metadata
  (`core/tx.ts`, `core/tx-build.ts`), checked against CML (policy id, metadata hash, id, fee);
  the test network checks mints as the ledger does and learns token names from their metadata;
  the test wallet shows "Mint …" / "Burn …" before it signs. New port `funds.ts`
  (`AccountFunds`, implemented by accounts); `TxSubmitter.currentSlot()`.
- Drafts: **Your own tokens**, **Your username as an NFT**, **Keeping costs low**, **Run it
  yourself**.

- **`/build` — how cardafin is built**, one public page for sceptics: what it does and never
  does, the parts and the rules between them, the stack, every database table and column, the
  sign-in, wallet, payment and explorer flows, every route, security line by line, the test
  layers, eighteen traps, the build plan step by step with its gates, and what is not done.
  Linked from the landing page and the footers.
- `/console`: module descriptions come from each module's registered summary (not half a
  README line); the stale "Done when" box is gone; the server-wallet panel says what it is.

- **Public profiles** at `/@username` (`GET /v1/profiles/public`): the username, the display
  name and since when — never emails or wallets — and a Pay button when the person can be paid.
- **One header everywhere**: Profile · Wallets · Explorer · Help, then Sign in / Create your
  profile or your @username (sign out is on the profile page). On the dev console only, a
  **Dev** menu — Test network, Test inbox, Drafts, Console — built only where `/console/config`
  answers, so production never shows it. On a narrow screen the four places fold into a Menu.
- `/testnet` lists **every user** of the console — username, display name, emails, wallets and
  balances, sign-in wallets, open sessions — each linking to their public profile.

- **Explorer (`explorer`)** at `/explorer`, in the main navigation: the chain as anyone may see
  it — latest transactions, epoch and tip, pools, tokens and NFTs; a transaction with its
  inputs (and the transaction each came from), outputs (and what spent each), fee, size,
  epoch/block/slot, minted or burned tokens, certificates and who paid whom; an address (kind,
  payment credential, stake address, balance, UTxOs, transactions); a stake account (pool,
  rewards, every address and its balance, total, transactions, delegation history); an asset
  (CIP-14 fingerprint, policy, supply, holders, mints, transactions); a pool and its
  delegators; search by id, ticker, name or test-network name. Public chain data only. New
  port `explorer.ts` (`ChainExplorer`), routes `/v1/explorer/*`, CIP-14 fingerprints in
  `src/core/fingerprint.ts`.
- **Two weeks of history on the test network.** Four more test wallets — Grace (freelancer),
  Heidi (café), Ivan (mints and trades tokens), Judy (saves on enterprise addresses) — pay
  each other, clients, a landlord, a supplier and café customers: about a hundred
  transactions built with the app's own transaction builder, plus Ivan's IVN token and
  artworks minted and some IVN burned. The test network now keeps every transaction, follows
  the clock (one-day epochs, rewards each epoch), records faucet funds, mints, returns and
  certificates, and is saved to `.data/testnet.json` so it survives a restart.
- Harness: **mint a token or NFT** to any address; fund with any token the network knows;
  each test account's public key (`acct_xvk1…`) with a Copy button; transactions link to the
  explorer.
- `npm run testnet:link` (`scripts/link-test-wallets.mjs`): put test wallets on a profile of the running console
  through the API — email code from the test inbox, a signed link message, account keys shared.

- **Wallet management (`accounts`).** Wallets with several stake accounts;
  every address by CIP-1852 path — receive, change and enterprise — shown 20
  by default, up to 100; used addresses found further down a chain; the
  gap-limit scan (20) and a deep scan; pools and rewards; changing a pool with
  the stake key's signature (on the test network); a portfolio with locked
  min-ADA. A Manage page per wallet at `/wallet`.
- BIP32-Ed25519 public derivation (`src/core/bip32.ts`) and CIP-1852 address
  building (`src/core/cip1852.ts`), checked against CML.
- **The test network** (`src/adapters/testnet/`): pools, epochs, rewards,
  asset metadata, and a seeded scenario with six test wallets whose funds are
  hidden on purpose. A harness page at `/testnet`. New ports `stake.ts` and
  `asset-info.ts`.
- The test wallet holds several wallets: the six test wallets, recovery
  phrases with CIP-1852 accounts, single keys; it can share an account public
  key (`experimental.getAccountPub`) after approval.
- Usernames: 3–30 characters (was 10).
- **Wallets, keys and tracking** (decided in `web/drafts/wallets-plan.html`). On the profile,
  every stake account is its own entry under the wallet it came from, with the wallet's kind
  (phone, browser, hardware, watch-only, or your own label) and how cardafin knows they belong
  together ("shared together by …", "grouped by you"). Connecting a wallet shares the keys of
  all its accounts in the same window as the connection (CIP-104 extension at `enable`): used
  accounts are listed, the next one offered as *available*. Paste an account key
  (`acct_xvk1…`, `xpub1…`, hex) to watch cold storage: watch-only, never signs in; phrases
  and private keys are refused unread. **Tracking numbers** per chain — receive, change,
  enterprise, and the new enterprise change — 20 by default, presets 20/50/100, up to 100;
  they replace the deep scan. A **key details** panel (acct_xvk, fingerprint, path, stake key,
  furthest used per chain, where the key came from, forget it). `/tracked`: every tracked
  address, filterable, exported as CSV or JSON. **Only what is certain**: each account is
  ✓ proven yours (signed) or 👁 watched; the portfolio counts proven accounts only; no
  grouping by hand — a wallet is what one connection shared, a pasted key stands alone;
  "Prove it's yours" links a watched account with one signature. Migration `accounts/002`
  keeps existing wallets; two profiles may watch one account.
- Help: a **Staking** section — how it works, why Cardano uses it, where rewards come from
  (reserve, fees, treasury, pool cost and margin), when they arrive, a worked example.
- **Simple and Advanced** wallet pages (decided in `web/drafts/wallets-next.html`): Simple by
  default — balance of accounts proven yours, staking in words, funds found further down,
  Receive (the next unused address), accounts with their pool (choose or change it in place),
  holdings, Cardano words with help links. An Advanced switch in each wallet, remembered per
  wallet, shows tabs, paths, tracking numbers (20 is automatic; up to 100), key details and
  menus. Migration `accounts/003`.
- **Wallets page, and sending and receiving without setup.** Wallets have their own page
  (`/wallets`): the total, Send, Receive, every wallet and account, holdings, activity; the
  profile shows a summary and links there. Receive asks one thing — which account should the
  money go to? — with the last choice picked, shows your username and gives an address; it is
  private by itself when the wallet shared a spare account. Any account can receive and pay,
  with or without its account key (the wallet gives an address or the change address). The
  account paid from last is offered next; coins can be picked by hand. Migration
  `accounts/005`.
- **Sending money** (decided in `web/drafts/payments-plan.html`). Send to an @username, an
  exact email or any address; ada, tokens and NFTs together, with the ada tokens must carry
  added and shown. Payments to a person land in their **inbox** — an unused account of theirs,
  one fresh enterprise address per payment, 100 per inbox account, then the next — so payers
  never see the rest of their money. Addresses are revealed only inside a transaction built
  for a signed-in payer who holds the funds; unsigned after 15 minutes, retired for good;
  limits per payer and per recipient; attempts shown. Emails with no profile get an invitation
  and the payment waits (nothing held) until the payer can finish. The payer's wallet signs
  (CIP-30 `signTx`); cardafin submits. Move the inbox to your account in one signature; tidy an
  account grown big into a fresh one. Receiving settings: findable by username and/or email,
  who can pay, pay-from default. New: `src/core/tx.ts` and `tx-build.ts` (Conway transactions,
  exact fee and min-ada, checked against CML), ports `people` and `submit`, the test wallet's
  `signTx`, the test network's `submitTx`, `/send`, migration `accounts/004`.
- **Help page in pictures** (`/help`): one phrase → Bitcoin, Ethereum and
  Cardano paths; the Cardano tree (accounts → receive, change, stake);
  base, enterprise and stake addresses with a real example; who can link
  addresses; change as a three-step story; how a balance adds up; the
  20-address rule. Diagrams are inline SVG; no inline scripts.

- **Profiles.** Email is the anchor: sign in with a 6-digit code (sign-up for a
  new address), choose a username (3–30 characters), attach any number of
  wallets by signing a `link` message, sign in with any attached wallet. A
  wallet with no profile is told so, and attached after email sign-up.
  Modules `sessions` (built from its brief) and `profiles` (new).
- Sessions: an opaque token stored hashed — an `HttpOnly` cookie for the web,
  a bearer token for apps (`client: "app"`), ready for the mobile app.
- `ports/database.ts` with SQLite (`node:sqlite`, tests and the dev console)
  and Postgres (`pg`, production) adapters; one contract suite runs on both.
  `npm run test:postgres` runs against a real, throwaway Postgres.
- `ports/mailer.ts`: a test inbox (dev console, `/inbox`) and SMTP
  (`nodemailer`, production). `npm run smoke:serve` runs the production
  server against Postgres and a local SMTP server.
- The website, redesigned: a landing page at `/`, `/signin`, `/profile`. The
  production server serves the public pages only, with a strict CSP.
- Routes declare who may call them (`api-key`, `public`, `session`); cookie
  POSTs must be JSON from the same origin. Error codes `CONFLICT` (409),
  `NOT_SIGNED_IN`, `INVALID_CODE` (401), `RATE_LIMITED` (429),
  `NOT_CONFIGURED` (503).

- **Wallet login (`identity`).** `POST /v1/identity/challenge` issues a
  five-minute, single-use challenge bound to a domain, network and purpose;
  `POST /v1/identity/verify` checks the CIP-30 `signData` answer (CIP-8
  COSE_Sign1 + COSE_Key, Ed25519 via `node:crypto`, stake key ↔ address by
  blake2b-224) and returns the verified stake address. Replay, cross-network
  replay, wrong domain, expiry, tampering, hashed or detached payloads, wrong
  curves and non-stake addresses each have a test and a specific error.
- `src/core/cbor.ts` (the COSE subset, refusing everything else) and
  `src/core/blake2b.ts` (any digest size; 224 and 160 are Cardano's).
- Error codes `INVALID_SIGNATURE`, `UNKNOWN_CHALLENGE`, `WRONG_DOMAIN`,
  `CHALLENGE_EXPIRED` (401).
- **`test-wallet/`, the Cardafin Test Wallet**: a CIP-30 Chrome extension
  holding one test key, with approval windows for connecting and signing.
  Shares no code with `src/`; its `signData` output is byte-identical to
  Emurgo's cardano-message-signing for the same key.
- Sign in on the product page (`web/index.html`), and a working login panel
  in the console.
- `npm run test:interop` — cardafin and the test wallet against Emurgo's
  library and CML (needs `npm ci`). One such signature is kept in
  `src/capabilities/identity/fixtures.ts` for the offline suite.
- `npm run test:e2e` — Chromium with the test wallet loaded, clicked through
  by Playwright.
- `npm run wallet:install` — installs the test wallet into a Chrome profile
  for good (Extensions.loadUnpacked, plus Developer mode), so it survives
  restarts; `--load-extension` does not.
- `docs/TESTING.md` — the test setup, layer by layer.
- `/drafts` on the dev console: plans as interactive pages (`web/drafts/`),
  whose decisions are answered in the page and saved to
  `docs/drafts/<draft>.answers.json`. First draft: profiles.
- `npm run console:probe` signs in for real and checks the replay is refused.

- Port contracts for the five planned modules — `identity`, `challenges`,
  `clock`, `accounts`, `policies`, `oauth`, `sessions`, `provider` — recorded
  in `src/ports/frozen.json` so a contract change shows up as a manifest diff.
- Capability convention: one module per folder, registered in one line in
  `src/capabilities/registry.ts`, with tests enforcing that every folder is
  registered, that paths stay under their own module's name, and that no
  module imports another.
- Published specification vectors in `src/fixtures/` — BLAKE2b at 512, 224 and
  160 bits (512 is RFC 7693's reference value) and all eight CIP-14 asset
  fingerprints.
- `npm run console` — the whole service over the in-memory adapters with no
  `node_modules`, no network and no key, plus a browser page.
- `npm run console:probe` — the same checks printed as text, for use without a
  browser; non-zero exit if a route answers unexpectedly.
- `web/login.mjs` — the CIP-30 browser half of wallet login, including the
  wrong-network guard.
- CI: an `offline` job that installs nothing and asserts `node_modules` is
  absent before running the suite, the probe and the port-contract check.
- `CONTRIBUTING.md`, `SECURITY.md`, `CODE_OF_CONDUCT.md`, issue and pull
  request templates.

### Changed

- **`/console` is gone.** Its endpoints moved to `/dev/config` and `/dev/inbox`; the Dev menu
  has Test network, Test inbox, Drafts and How it's built. The wallet-login e2e tests drive the
  same steps from an ordinary page.

- Paying by email never tells the payer whether the email is a member: a member with no wallet
  gets the same refusal as no one at all.
- `/build` checked line by line against the code and corrected (port count, what production
  needs to start, where a payment lands, the membership rule, the health route, change
  addresses), and extended with tokens.

- **Paying someone who is not on cardafin is no longer possible.** A username or email is paid
  only if it belongs to a profile that has added a wallet; anyone else is refused, with the same
  words whether or not the email has a profile. The waiting payment, the invitation email and
  the "Finish" step are gone (`/v1/accounts/send/waiting` removed, `finishing` no longer
  accepted); the payee search offers only people who can be paid.

- **Licence: MIT → Apache License 2.0**, for the patent grant in §3. Commits up
  to `9583f21` remain available under MIT to anyone who already had a copy.
- Every source file now carries a two-line SPDX header, enforced by
  `src/core/license.test.ts`.
- `web/**/*.test.mjs` runs under `npm test`; the glob previously covered only
  `src`, so the browser tests had never run.
- The five module folders hold a brief and a route declaration. Routes answer
  `501 NOT_IMPLEMENTED` with a pointer to their README until implemented.

### Fixed

- `scripts/freeze-ports.mjs` stripped block comments after filtering blank
  lines, so reflowing a doc comment changed a port's fingerprint. Comments are
  now genuinely free, with a test.

## v1 — 2026-11-08

The wallet manager, in the step order of `docs/ARCHITECTURE.md` §8: pure core,
ports, in-memory adapters, the Lucid/Blockfrost adapter, config, a CLI, and a
`node:http` surface. Wallet create and restore, address derivation, balances
and UTxOs, sending ADA, native-token policies, minting and token transfers.
Untagged; `e642284` is the last commit of this phase.
