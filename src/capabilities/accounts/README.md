# accounts

Wallet management: stake accounts, addresses by derivation path, gap-limit discovery, delegation and portfolio.

## Status

Built. On the profile, every **stake account is its own entry, under the wallet it came
from**, labelled by kind (phone, browser, hardware, watch-only, or your own), and marked
**✓ proven yours** (its stake key signed) or **👁 watching** (not proven). The portfolio
counts proven accounts only, and shows what is watched beside it.

Each wallet page is **Simple** until its owner turns **Advanced** on, in that wallet
(remembered per wallet): Simple shows the balance of accounts proven yours, staking in plain
words, funds found further down, where to receive (the next unused receive address), each
account with its pool — choose or change it right there — and what the wallet holds, with
Cardano's own words and help links. Advanced adds the tabs, paths, tracking numbers, tables,
key details and every menu. Looking is **automatic** for everyone (the 20-address rule);
numbers up to 100 are Advanced. Each wallet has
a page (`/wallet?id=…`): every address by CIP-1852 path up to the account's **tracking
numbers**, what was found further down, where each account stakes, and the account key's
details. `/tracked` lists every tracked address of the profile, filterable, exportable as CSV
or JSON. Runs against the test network in development (`src/adapters/testnet/`); a
real-network adapter for the same ports is still to do, so on `npm run serve` these routes
answer 503 for now.

Decisions behind this: `web/drafts/wallets-plan.html`, answers in
`docs/drafts/wallets-plan.answers.json`.

## What cardafin can know, and from what

| It was given | cardafin can show |
|---|---|
| a stake address (a linked wallet) | its delegation; every **base** address on chain carrying its stake key, at any index — one query |
| the **account public key** (shared on connect, or pasted) | every address of the account by path — receive, change, enterprise receive and change — including unused ones, and **enterprise** addresses, which carry no stake key and cannot be found any other way |

The account public key (public key ‖ chain code, CIP-104 style) is public: it derives
addresses, never signatures. A key shared for a linked stake address must derive exactly it.
cardafin never asks for, sees or handles a recovery phrase or private key; a pasted one is
refused before it is read (`src/core/account-key.ts`).

## Wallets, stake accounts, and how cardafin knows them

A **wallet** (a `wallet_groups` row) is what the person thinks of as one wallet — "Frank",
"Cold storage" — with an optional **kind**: `phone`, `browser`, `hardware`, `watch`, or
`custom` with its own label. It holds **stake accounts** (CIP-1852 accounts 0, 1, 2 …). Each
row is one profile's view of one stake address (key: owner + stake address), so two profiles
may watch the same account.

- **Linked** — its stake key signed a `link` message (the sessions module's credential): it
  signs in to the profile. Otherwise it is **watch-only**: everything visible, no way in.
- **Source** — `link` (signature only, no key), `connect` (the wallet shared the key when
  connecting), `paste` (the person pasted an exported key: `acct_xvk1…`, `xpub1…`, 128 hex).
- **Available** — a wallet shared it, nothing has used it yet: shown, not counted; listed by
  itself once it is used, or when the person adds it.
- **Only what is certain.** Nothing can prove two accounts share a recovery phrase, so
  cardafin never claims it and nobody can group accounts by hand. A wallet is the accounts
  one wallet app shared in one connection — a fact cardafin saw ("shared together by
  Eternl"). A later connection joins that wallet only if it shares an account already in it
  (the same stake address). A pasted key always stands alone. An account that shared no key
  and only signed sits in a wallet of its own until a connection shares its key alongside
  others.
- **Proven yours** means its stake key signed a `link` message: counted in the portfolio, able
  to sign in. Watched accounts (shared or pasted) are visible in full, never counted; "Prove
  it's yours" links one with a signature.

**Connecting** (`POST /v1/accounts/wallets/connect`): the wallet connects and, in the same
window (CIP-30 `enable({ extensions: [{ cip: 104 }] })`), shares the keys of all its
accounts; the active account signs a `link` message. The signed account always joins; of the
others, the used ones are listed and the first unused one is offered as available — as a
wallet discovering accounts stops at the first unused one.

## Tracking numbers: how far to look

Per stake account and chain — receive `…/0/i`, change `…/1/i`, enterprise receive `…/0/i`
and enterprise change `…/1/i` (no stake part) — 20 by default, presets 20 / 50 / 100, your own
up to **100** (`TRACK_MAX`, `discover.ts`). 20 is automatic — what every wallet does — and the
only thing Simple mode uses; the numbers are shown in Advanced. Decided in
`web/drafts/wallets-next.html`.

- **Base chains** are found whole through the stake key, at any index: the number is how many
  are *listed*. Used ones further down show under **Found outside what you track**, with their
  path (placed by deriving up to 100), and count in every total.
- **Enterprise chains** are looked up one by one: the number is how far cardafin *looks* —
  then on past it by the 20-address rule while used ones turn up (a gap of 19 is crossed, 20
  is not), never past 100. 0 means not looked at. Each lookup is a request on a real network.
- "Used" means ever used (`AccountReader.isUsed`): a used-then-emptied address keeps a look
  going, and shows as *used · empty*.
- **Furthest used** per chain is in the key details: past the number you track means raise it.

## Payments

Decided in `web/drafts/payments-plan.html` (answers in `docs/drafts/payments-plan.answers.json`).
`payments.ts` and `payments-store.ts`; the transaction maths is in `src/core/tx.ts` and
`src/core/tx-build.ts`.

- **Find** a person by username (prefix search, among those findable by username), by exact
  email (never looked up while typing — that would tell anyone who is a member), or pay any
  address. People are found through the `PeopleDirectory` port (profiles) and emails through
  `AccountLinkStore` (sessions).
- **Nothing to set up.** Payments to a person go to the account they chose last ("receive
  into"), else their main account. Private when that wallet shared a spare account (below);
  otherwise the account's next address — or, for an account cardafin has no key for, an
  address its wallet gave (CIP-30 `getChangeAddress`, checked to carry that stake key) or one
  it already uses. Paying works the same way for any account: without its key, its coins are
  found by stake key and change goes to the address its wallet gives. The account paid from
  last is offered next. Coins can be picked by hand (`coins`).
- **Where it lands, privately** (`receive_settings.mode`: `inbox`, the default, or `open`). The inbox is
  an account of the recipient's used for nothing else — never one that signs them in — and each
  payment gets the next one-time **enterprise** address of it (no stake part, a fresh payment
  key): no payer sees their other money, and no two payments can be linked. An inbox hands out
  `INBOX_SIZE` (100) addresses, then the next unused account with a key takes over (a
  connection always shares one spare). Every slot handed out is recorded in `payments`, unique
  per (inbox account, index), and the account view always looks that far — nothing handed out
  is ever lost.
- **Against harvesting**: the address appears only inside the transaction built for a
  signed-in payer whose account holds the amount (checked before a slot is taken); a payment
  not signed within 15 minutes expires and its address is never used again; a payer has at most
  5 payments open, a person at most 20 unfinished to them; the recipient sees how many were
  started and dropped today.
- **Only people who can receive**: a username or email is paid only if it belongs to a profile
  that can receive (it has added a wallet). An email with no profile — or one hidden from email
  search — is refused with the same words either way; a profile with no wallet is refused too
  and is not offered in the search. Nothing waits and no one is invited.
- **Signing**: cardafin builds the transaction from the pay-from account's coins (found through
  its key), with the payment key hashes as required signers; the payer's wallet signs it
  (CIP-30 `signTx`, witnesses only) and cardafin submits it through the `TxSubmitter` port.
  Notes stay off chain; the recipient gets an email.
- **Moving** between one's own accounts (`POST /v1/accounts/move`): the inbox drain and the
  tidy-up for an account grown big — everything to another account's next receive address, at
  most 60 coins per transaction.
- **A wallet paying by name** (`POST /v1/accounts/pay-address`, used by the Cardafin Wallet
  extension, which builds and signs its own transactions): the address is made exactly as a
  quote makes it — the inbox's next one-time address, else the account's own — and recorded as
  `given`. cardafin never sees that transaction, so a given address is never expired (money may
  still arrive) and is not activity; the inbox always looks that far, as for every slot. This
  relaxes one rule above: the payer's funds cannot be checked first (no amount is sent). In its
  place: a signed-in session, 10 asks per session per 10 minutes (refused ones count), the
  per-recipient cap counting given addresses of the last 15 minutes, and every refusal —
  unknown, hidden, no wallet, only-paid-before — the same words (`cannot-pay`).
- **Notifications** (`GET /v1/accounts/notifications`): no new store — payments to you whose
  status is `paid` since the cursor (`paidAt`), and every one-time address of yours (paid,
  given or shared) that holds coins now, i.e. waiting to be moved.
- Paying from an account holding more than ten times the payment (and over 1,000 ₳) warns:
  the payee can see the account paid from.

## Delegation

`POST /v1/accounts/delegation` takes the pool and a fresh `proof-of-holding` signature from
that stake key. On the test network (which implements `StakeDelegator`) that applies the
delegation, effective two epochs on. On a real network it answers `NOT_IMPLEMENTED`: it
needs a certificate transaction the wallet signs, which is not built yet.

## Portfolio

`portfolio.ts` folds UTxOs into ADA, tokens (by policy, with names and decimals from
`AssetInfoReader`) and NFTs, and works out how much ADA is **locked** as min-ADA beside
tokens — the "spendable" figure is honest.

## Routes

| Route | Access | |
|---|---|---|
| `GET /v1/accounts/wallets` | session | every wallet on the profile: its stake accounts (proven or watched), available ones; `portfolio` (proven) and `watching` |
| `GET /v1/accounts/wallet?id=` | session | one wallet: every stake account in full, with key details |
| `GET /v1/accounts/tracked` | session | every tracked address of the profile, one row each (the `/tracked` page exports it) |
| `POST /v1/accounts/wallets/connect` | session | `{ rewardAddress, accounts: [{ publicKeyHex, index? }], walletName?, walletApp? }` |
| `POST /v1/accounts/keys` | session | `{ key, accountIndex?, walletName? }` — a pasted account key, on its own |
| `POST /v1/accounts/stake-accounts` | session | `{ rewardAddress, accountPublicKeyHex?, accountIndex?, walletName? }` — one account |
| `POST /v1/accounts/stake-accounts/activate` | session | `{ rewardAddress }` — an available account, listed from now on |
| `POST /v1/accounts/stake-accounts/forget-key` | session | `{ rewardAddress }` — a linked account falls back to its stake address; a watch-only one goes |
| `POST /v1/accounts/stake-accounts/remove` | session | `{ rewardAddress }` — watch-only or available; unlink a linked one first (`/v1/sessions/unlink`) |
| `POST /v1/accounts/settings` | session | `{ rewardAddress, track: { external, internal, enterprise, enterpriseInternal } }`, each 0–100 |
| `POST /v1/accounts/wallet/rename` | session | `{ id, name }` |
| `POST /v1/accounts/wallet/mode` | session | `{ id, advanced: boolean }` — Simple or Advanced, for that wallet |
| `POST /v1/accounts/wallet/kind` | session | `{ id, kind: phone \| browser \| hardware \| watch \| custom \| null, label? }` |
| `GET /v1/accounts/payees?q=` | session | who a payer can pay: usernames by prefix; emails and addresses recognised |
| `GET /v1/accounts/receiving` | session | how you receive: inbox, who can find and pay you, pay-from default, attempts today |
| `POST /v1/accounts/receiving` | session | `{ receiveRewardAddress?, receiveAddress?, mode?, findByUsername?, findByEmail?, whoCanPay?, payFromRewardAddress?, inboxRewardAddress? }` |
| `POST /v1/accounts/receiving/address` | session | `{ rewardAddress?, walletAddress? }` → an address to share: one-time when private, else the account's own |
| `POST /v1/accounts/pay-address` | session (cookie or app bearer) | `{ to: "@username" \| email }` → `{ display, displayName, address, oneTime, expiresAt }`: where a payment to that person lands, for a wallet that builds its own transaction; one answer (`cannot-pay`) for anyone who cannot be paid; 10 per session per 10 minutes |
| `GET /v1/accounts/notifications?since=` | session (cookie or app bearer) | `{ items, cursor, waiting }`: payments to you paid since the cursor, and money waiting on your one-time addresses |
| `GET /v1/accounts/coins?rewardAddress=` | session | an account's coins, for choosing them by hand |
| `POST /v1/accounts/send/quote` | session | `{ to: { username \| email \| address }, amounts: { lovelace?, <unit>? }, payFrom?, note?, changeAddress?, coins? }` → the transaction to sign; refused (`not-found`, `cannot-receive`) for someone who cannot be paid |
| `POST /v1/accounts/send/submit` | session | `{ id, witnessSetHex }` → `{ txHash }` |
| `POST /v1/accounts/send/cancel` | session | `{ id }` |
| `GET /v1/accounts/activity` | session | payments sent, received and moved |
| `POST /v1/accounts/move` | session | `{ fromAccount, toAccount }` → the transaction to sign |
| `GET /v1/accounts/pools` | public | pools and the current epoch |
| `POST /v1/accounts/delegation` | session | `{ rewardAddress, poolId \| null, nonce, domain, signature }` |

## Tests

`discover.test.ts` (tracking numbers and the gap edges), `portfolio.test.ts`,
`store.contract.ts` on SQLite and Postgres (including the migration from before tracking
numbers), and `service.test.ts` — each test wallet's scenario on the seeded test network,
connecting, pasting, watching, proving, forgetting; `payments.test.ts` and
`payments-store.contract.ts` (SQLite and Postgres, including two payers racing for a slot);
`test-wallet/test/payments.test.mjs` — a payment signed by the test wallet's real keys and
applied by the test network. `src/core/account-key.test.ts` for pasted
keys, `src/core/tx.test.ts` and `interop/tx.interop.mjs` (against CML) for transactions,
`web/tracked.test.mjs` for the exports. In a browser: `e2e/wallets.e2e.mjs`,
`e2e/payments.e2e.mjs`.

## Done when

`npm run check` passes with the tests you add under
`src/capabilities/accounts/`, and `npm run console:probe` shows every `accounts`
route answering 200 instead of 501.


See `../README.md` for the rules every module keeps.
