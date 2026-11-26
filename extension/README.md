# Cardafin Wallet

A Cardano wallet for Chrome: several wallets and accounts, every asset side by side,
send, receive, staking, NFTs, a connector for any Cardano site (CIP-30), and a link to
your cardafin profile. `ARCHITECTURE.md` is how it is built.

**Test networks only for now.** Mainnet is off until you type `I UNDERSTAND` in
Settings, and the signing code has not had a security review: do not put real funds in it.

## Install

`chrome://extensions` → turn on **Developer mode** → **Load unpacked** → choose this
`extension/` folder. Pin it from the puzzle-piece menu.

After pulling changes, press **Reload** on it in `chrome://extensions`.

## Try it against the dev console

```sh
export PATH=~/.nvm/versions/node/v24.14.1/bin:$PATH   # Node 24
npm run console                                       # http://localhost:8787
```

In the wallet: create or import a wallet (the test phrases are in
`test-wallet/fixtures/test-wallets.js`), then **Settings → Network → Dev console**.
Everything works offline there: balances, history, send, staking, and connecting the
site at http://localhost:8787.

To link the wallet to cardafin, put the wallet on a profile on the site first (Profile →
Attach a wallet), then **Settings → cardafin → Link**. After that the popup shows your
@username, you can send to @usernames and emails, and signing in to that site takes one
tap.

## On Preview and Preprod

Chain data comes from [Koios](https://koios.rest); no key is needed.

## Develop

- `lib/` is plain ES modules with no browser APIs; `npm test` runs its tests offline.
- `vendor/core/` is generated from `src/core`: run `node scripts/vendor-core.mjs` after
  changing the core (a test fails while it is stale).
- UI pages render outside the extension from `ui/mock.js` — serve the folder and open
  `ui/popup.html?state=unlocked`, `ui/app.html`, `ui/approve.html?request=signTx`.
