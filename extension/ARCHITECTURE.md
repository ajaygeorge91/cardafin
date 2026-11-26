# Cardafin Wallet — the browser extension

A Cardano wallet for real use, as a Chrome (MV3) extension: many wallets, many accounts,
portfolio, activity, NFTs, send, receive, staking, a CIP-30 connector for any site, and a
link to a cardafin profile. `test-wallet/` stays what it is — the test tool the e2e suite
drives. This is a separate extension with its own id.

This file is the contract the parts are built against. Change it only with the coordinator.

## Rules

- **Plain ES modules, no build step, no npm packages.** Everything under `extension/` runs
  as shipped. Node builtins only in tests.
- **One source of truth for Cardano.** CBOR, addresses, keys, fees and transaction building
  come from `src/core` (TypeScript), copied to `extension/vendor/core/*.js` by
  `node scripts/vendor-core.mjs` (Node 24 `module.stripTypeScriptTypes`, imports rewritten
  `.ts` → `.js`). The copy is committed; `extension/test/vendor.test.mjs` fails if it is
  stale. Never edit `vendor/` by hand.
- **`lib/` never touches `chrome.*`.** It takes a `storage` / `session` / `fetch` / `clock`
  it is given, so `node --test` runs it offline. Only `background.js`, `content/*` and
  `ui/*` touch browser APIs.
- **Tests are offline.** Providers are tested with a fake `fetch` and recorded responses.
  `npm test` runs `extension/**/*.test.mjs`.

## Layout

```
extension/
  manifest.json            MV3. name "Cardafin Wallet". permissions: storage, alarms.
                           content scripts on <all_urls> (document_start).
  background.js            service worker: wires lib/service.js to chrome.runtime / storage / alarms / windows
  content/inject.js        page world: window.cardano.cardafin (CIP-30 initial API)
  content/bridge.js        isolated world: relays page <-> background
  lib/
    service.js             the message API below: handle({ method, params }, sender) -> result
    storage.js             the schema below, versioned, with migrations
    vault.js               password -> PBKDF2-SHA256 (600k) -> AES-GCM; encrypt/decrypt wallet secrets
    keyring.js             mnemonic <-> entropy (BIP-39), root/account keys (CIP-1852), sign tx bodies and CIP-8 data
    bip39.js, wordlist.js  (from test-wallet/lib)
    cip30.js               the dApp API: enable, getNetworkId, getUtxos, getBalance, getUsedAddresses,
                           getUnusedAddresses, getChangeAddress, getRewardAddresses, signTx, signData,
                           submitTx, getCollateral, getExtensions
    permissions.js         which origins may call, per network and account
    approvals.js           the queue of requests waiting for the person (connect / signTx / signData)
    providers/index.js     choose by network
    providers/koios.js     preview / preprod / mainnet over Koios REST (no key)
    providers/dev.js       the cardafin dev console's test network (http://localhost:8787)
    tx.js                  build send / delegate / stop / withdraw from the core; decode any tx for approval
    assets.js              asset units, names, tickers, decimals, NFT images (CIP-25 / CIP-68), formatting
    cardafin.js            the link to a cardafin profile (below)
  vendor/core/*.js         generated from src/core
  ui/
    kit.css                the design system (same tokens as web/site.css)
    kit.js                 DOM helpers + call(method, params) -> background (or ui/mock.js outside the extension)
    mock.js                fixture answers for every method, so pages render in a plain browser tab
    popup.html/.js         the toolbar popup (380 x 600)
    approve.html/.js       the window a site's request opens
    welcome.html/.js       create / import, in a full tab
    app.html/.js           the full view (portfolio, activity, NFTs, staking, address book, sites, settings)
    lib/qr.js              QR encoder (byte mode), for Receive
  test/                    node --test, *.test.mjs
```

## Security model

- **Unlock is not spend.** The password unlocks *viewing* (for `autoLockMinutes`, default
  15). Every signature — a send, a stake change, a site's signTx or signData, the cardafin
  sign-in — asks for the password again, decrypts the secret, signs, and drops it. Private
  keys are never held between requests, never in `chrome.storage.session`, never sent to a UI
  page, never logged.
- While unlocked, `chrome.storage.session` (memory only, `setAccessLevel` TRUSTED_CONTEXTS)
  holds `{ unlockedUntil }`. Account public keys live in the vault record (they reveal
  balances, not funds); read APIs still answer only while unlocked.
- **Sites get CIP-30 and nothing else.** A site must be connected (a person approved it, for
  this network) before any call but `isEnabled`. Every signTx / signData opens the approve
  window. Closing the window is a reject.
- **Mainnet is off by default.** `network.set('mainnet')` refuses until
  `settings.mainnetEnabled` is set, which the service accepts only as
  `settings.set({ mainnetEnabled: true, confirm: 'I UNDERSTAND' })` — the Settings page sends
  it after the person types the phrase. The signing code is not constant-time: say so on that screen.
- The recovery phrase is shown at creation (and must be confirmed by picking 3 of its words)
  and again only through `vault.revealMnemonic`, which needs the password.

## Storage (`chrome.storage.local`, key `wallet`)

```js
{
  v: 1,
  vault: {
    kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: 600000, salt: '<hex>' },
    check: { iv: '<hex>', ct: '<hex>' },          // encrypts a known string: verifies the password
    wallets: [
      { id, name, kind: 'hd', secret: { iv, ct },  // entropy, encrypted
        accounts: [{ index, name, xvk: '<acct_xvk1…>' }] },
      { id, name, kind: 'watch', stakeAddress: 'stake…' },
    ],
  },
  active: { walletId, account },                  // account index (0 for watch)
  network: 'preview' | 'preprod' | 'mainnet' | 'dev',
  settings: { autoLockMinutes: 15, mainnetEnabled: false, currency: null, devServer: 'http://localhost:8787' },
  sites: { '<origin>': { networks: ['preview'], walletId, account, connectedAt } },
  addressBook: [{ id, name, address }],           // address may be a bech32 address or '@username'
  cardafin: { server, token, username, linkedWalletId, linkedAccount } | null,
}
```

## Message API (UI -> background)

`call(method, params)` resolves to the value or throws `{ code, message }`. Codes:
`LOCKED`, `BAD_PASSWORD`, `NOT_FOUND`, `INVALID`, `INSUFFICIENT_FUNDS`, `NETWORK`, `REFUSED`,
`MAINNET_DISABLED`. Quantities are **strings** of integers (lovelace or base units).
An asset `unit` is `'lovelace'` or `policyId + assetNameHex`.

| method | params | value |
|---|---|---|
| `state.get` | — | `{ status: 'new'\|'locked'\|'unlocked', network, wallets: [{ id, name, kind, accounts: [{ index, name }] }], active, settings, cardafin: { linked, username, server } }` |
| `vault.generateMnemonic` | — | `{ words: string[24] }` |
| `vault.create` | `{ password, words, name }` | `{ walletId }` (first wallet sets the password; later ones need the current one) |
| `vault.import` | `{ password, words, name }` | `{ walletId }` |
| `vault.unlock` / `vault.lock` | `{ password }` / — | `{}` |
| `vault.changePassword` | `{ oldPassword, newPassword }` | `{}` |
| `vault.revealMnemonic` | `{ walletId, password }` | `{ words }` |
| `wallets.addWatch` | `{ name, stakeAddress }` | `{ walletId }` |
| `wallets.rename` / `wallets.remove` | `{ walletId, name }` / `{ walletId, password }` | `{}` |
| `accounts.add` / `accounts.rename` | `{ walletId, password }` / `{ walletId, index, name }` | `{ index }` / `{}` |
| `active.set` | `{ walletId, account }` | `{}` |
| `network.set` / `settings.set` | `{ network }` / partial settings | `{}` |
| `portfolio.get` | — (active account) | `{ assets: Asset[], lovelace: { total, spendable, lockedWithTokens } }` |
| `activity.list` | `{ before? }` | `{ items: Activity[], next? }` |
| `addresses.get` | — | `{ receive, change, stake, used: [{ address, path }] }` |
| `send.quote` | `{ to, assets: [{ unit, quantity }] }` | `Quote` (`to`: bech32 address, `$handle` later, `@username` or email via cardafin) |
| `send.submit` | `{ quoteId, password }` | `{ hash }` |
| `staking.get` | — | `{ registered, pool: Pool \| null, rewards, deposit, earned?, nextRewardAt?, delegatedSinceEpoch? }` |
| `staking.pools` | `{ query? }` | `{ pools: Pool[] }` |
| `staking.quote` | `{ action: 'delegate'\|'stop'\|'withdraw', poolId? }` | `Quote` |
| `staking.submit` | `{ quoteId, password }` | `{ hash }` |
| `sites.list` / `sites.revoke` | — / `{ origin }` | `{ sites: [{ origin, networks, account: { walletId, index, name }, connectedAt }] }` / `{}` |
| `approvals.current` | `{ id }` | `Request` |
| `approvals.resolve` | `{ id, approve, password? }` | `{}` |
| `addressBook.list` / `.add` / `.remove` | — / `{ name, address }` / `{ id }` | `{ entries }` / `{ id }` / `{}` |
| `cardafin.link` | `{ password, server? }` | `{ username }` |
| `cardafin.unlink` | — | `{}` |
| `cardafin.profile` | — | `{ username, displayName, avatarInitial }` |
| `cardafin.notifications` | — | `{ items: [{ id, text, at, href }] }` |

Shapes:

```js
Asset    = { unit, policyId, assetNameHex, name, ticker, decimals, quantity, fingerprint, isNft, image }
Activity = { hash, at, kind: 'sent'|'received'|'self'|'stake'|'mint'|'contract',
             deltas: [{ unit, name, quantity /* signed */ , decimals }], counterparty, fee }
Quote    = { quoteId, kind, to: { display, address, via: 'address'|'cardafin' }, fee, deposit,
             leaving: [{ unit, name, quantity, decimals }], minAdaAdded, expiresAt }
Pool     = { id, ticker, name, saturation, margin, fixedCost, delegators, current }
           // saturation and margin are fractions: 0.58 is 58%
Request  = { id, origin, kind: 'connect'|'signTx'|'signData'|'cardafinLogin', network,
             account, summary }   // summary: for signTx { leaving, receiving, fee, to, raw },
                                  // for signData { address, text|hex }, for cardafinLogin { username }
```

## Providers (`lib/providers/*`)

```js
{
  network, networkId,
  tip(): { slot, epoch, time },
  params(): ProtocolParams,                       // core/fees.ts shape + keyDeposit, poolDeposit
  utxos(addresses): Utxo[],                       // core shape (src/core/types.ts): { txHash, outputIndex, address, assets }
  accountAddresses(stakeAddress): string[],       // every used address with this stake part
  account(stakeAddress): { registered, poolId, rewards, controlled },
  txs(addresses, { before, limit }): TxSummary[], // { hash, at, inputs: [{address, assets}], outputs: [...], fee, certs, withdrawals, mint }
  assets(units): { [unit]: { name, ticker, decimals, image, isNft } },
  pools({ query }): Pool[],
  submit(cborHex): txHash,
}
```

`dev` reads the cardafin dev console: `/v1/explorer/*` and dev-only `/testnet/api/{tip,params,utxos,account,submit}`.

## The cardafin link (`lib/cardafin.js`)

- `cardafin.link` signs a `login` challenge from `POST /v1/identity/challenge` with the
  active account's stake key and calls `POST /v1/sessions/wallet` with `client: "app"`: the
  server returns a bearer token (no cookie). The account must already be on a profile;
  otherwise the error says to attach it on the site first.
- With a token the wallet can: show the profile, resolve `@username` / email to a one-time
  address (`POST /v1/accounts/pay-address`), and list notifications
  (`GET /v1/accounts/notifications`: payments received, requests waiting).
- **One-tap sign-in.** When a site's `signData` payload is a cardafin login message whose
  `Domain:` matches the site's own origin and that origin is the linked server, the approve
  window shows the short "Sign in to cardafin as @username" screen (`kind: 'cardafinLogin'`)
  instead of the raw message. It still asks for the password. Any other site gets the
  ordinary signData screen. `isCardafinLogin(origin, payloadText, linkedServer)` decides.
