# Cardafin Web Wallet

A Cardano wallet in your browser, as a Chrome extension, for building and
testing with cardafin. It speaks CIP-30 like Lace or Eternl do, and manages
**many wallets, each with many accounts**: create one (a new 24-word recovery
phrase, shown once — the wallet never shows it again), import one you have
(paste anything: it works out what it is), or add the ten test wallets;
rename, add accounts, remove. It asks you before it connects to a site,
signs anything, or shares an account key.

The popup has three tabs along the top: **Wallet** (the wallet and account in
use, its receive and stake addresses, its account key, connected sites), **All
wallets** (every wallet with its accounts — *Use* one, rename it where its name
is with ✎, *+ Account*, *Remove…* with a confirmation) and **Settings**
(network, recent requests, version). *Switch* on the Wallet tab slides to All
wallets with the wallet in use opened; *Use* slides back on the chosen account.
When the wallet refuses something, the popup says why in a red line at the
bottom.

(It used to be called the Cardafin Test Wallet; the folder is still
`test-wallet/`, so an installed copy keeps its id and its wallets.)

It comes with **ten test wallets**: Alice, Bob, Carol, Dave, Erin and Frank,
whose funds are placed on the test network on purpose, and Grace, Heidi, Ivan
and Judy, who have two weeks of history paying each other — see
`src/adapters/testnet/README.md`. Switch between them, and between their
accounts, in the toolbar popup.

It exists so wallet login can be built and tested without a real wallet,
a real key or a network. It is **not** a wallet for money: the key is stored
unencrypted in the browser profile, and the signing code is not
constant-time. Use test keys only.

## Install it (once)

**With a command.** Close Chrome, then:

```sh
npm run wallet:install -- --chrome /path/to/chrome --profile /path/to/user-data-dir
```

`--profile` is the folder Chrome's `--user-data-dir` points at
(`chrome://version` shows it as *Profile Path*, less the last folder). This
registers `test-wallet/` as an unpacked extension in that profile and turns
on Developer mode, which newer Chrome needs before it will run one. It stays
installed across restarts, however Chrome is started. Needs Chrome 126+.

**By hand.** Open `chrome://extensions`, turn on *Developer mode*, click
*Load unpacked*, and choose this `test-wallet/` folder. Same result.

Either way, pin it from the puzzle-piece menu if you want its icon in the
toolbar.

**After the files here change** (a `git pull`, say), Chrome keeps running the
old background code until the extension is reloaded: click *Reload* on it in
`chrome://extensions`, or close Chrome and run `npm run wallet:install` again.
A restart alone is not enough.

Not `--load-extension`: an extension loaded by that flag lasts only as long
as that one Chrome process, and the flag is ignored when Chrome is already
running. Restart Chrome without it and the wallet is gone.

It injects into `http://localhost/*` and `http://127.0.0.1/*` only, so it
never appears on a real site. To test on another host, add it to both
`matches` lists in `manifest.json` and reload the extension.

## Use it

1. `npm run console` and open http://localhost:8787/signin.
2. Choose *Sign in with a wallet*, then *Cardafin Web Wallet*.
3. The wallet opens a window. If it has no wallet yet, create one, import
   one or add the test wallets there. Then *Connect*.
4. The wallet opens a second window showing the exact message cardafin asks
   you to sign: the domain, the network, the purpose and a one-time nonce.
   *Sign* or *Reject*. Closing the window counts as *Reject*.
5. The console shows each step, ending with `Signed in as stake_test1…`, the
   stake address of your key.

The product page (http://localhost:8787/index.html, *Sign in*) runs the same
flow.

The toolbar popup shows the account's addresses, lists connected sites with a
*Disconnect* for each, lets you switch between testnet (network id 0) and
mainnet (id 1) in Settings, and keeps the last 20 requests you approved or
refused. Adding a wallet or changing the network disconnects every site.

## Wallets, accounts, and the account key

- **Recovery phrases** (12–24 BIP-39 words) are HD wallets: Icarus master key,
  BIP32-Ed25519, CIP-1852 paths `m/1852'/1815'/account'/role/index`, exactly
  as Lace and Eternl derive (checked against CML byte for byte). *+ Add account*
  adds the next account; signing works for the stake key and for any receive,
  change or enterprise address among the first 100.
- **Account public keys** (public key ‖ chain code) — in the spirit of the CIP-104
  proposal, not standard CIP-30. A site that connects with
  `enable({ extensions: [{ cip: 104 }] })` gets one more line in the same connect window:
  *Also share the public keys of this wallet's accounts* (ticked by default). Yes there means
  `api.experimental.getAccountPubs()` returns every account — the ones in use and the next
  one, as `{ index, publicKeyHex, rewardAddress }` — with no second window, and
  `getExtensions()` lists `{ cip: 104 }`. A site that did not get that yes sees one window
  for all of them together. `getAccountPub()` (the active account only) follows the same
  grant. A grant is for one wallet on one site, and goes when the site is disconnected or
  the network changes. The keys let a site list every address; they cannot sign.
  `api.experimental.getAccountIndex()` and `getWalletName()` say which account and which
  wallet is active.
- **Export**: the popup shows the active account's key as `acct_xvk1…` with a *Copy*
  button, for pasting into a site by hand (watch-only).
- **Single keys** (below) have no accounts and no account key.

## What you can import

*All wallets › + Add a wallet › Import* has one box. Paste, and before you press
*Import* it says what it found (or why it cannot use it):

| You paste | It becomes |
|---|---|
| a recovery phrase, 12–24 words — numbered, comma- or line-separated is fine | a wallet with accounts |
| a root key: `root_xsk1…` or `xprv1…` (96 bytes) | the same wallet as its phrase: every account |
| an account key: `acct_xsk1…` with its chain code (96 bytes) | a one-account wallet (no *+ Account*) |
| 64 hex characters | a single key (a 32-byte Ed25519 seed) |
| 128 or 192 hex characters | a single key (extended: scalar ‖ prefix [‖ chain code]) |
| `ed25519_sk1…`, `stake_sk1…`, `addr_sk1…` | a single key (32-byte seed, CIP-5) |
| `ed25519e_sk1…`, `stake_xsk1…`, `addr_xsk1…`, a 64-byte `acct_xsk1…` | a single key (extended, CIP-5) |
| a cardano-cli `.skey` file's JSON | a single key: `…SigningKeyShelley_ed25519` (seed) or `…ExtendedSigningKeyShelley_ed25519_bip32` |

Public keys (`…_vk`, `…_xvk`), a phrase with a wrong checksum, and a wallet
that is already here are refused with a reason. A stake key
(`1852H/1815H/0H/2/0`) signs in as the same stake address the full wallet
shows. `test/import.test.mjs` derives every form from one phrase and checks
each lands on the phrase's addresses.

The one key is both the stake key and the payment key, so the wallet's
payment address is a base address with the same credential twice. Login only
uses the stake (reward) address.

## What it implements

`window.cardano.cardafinweb`: `name`, `icon`, `apiVersion` (`1.0.0`),
`supportedExtensions` (`[{ cip: 104 }]`),
`experimental.{getAccountPub, getAccountPubs, getAccountIndex, getWalletName}`,
`isEnabled()`, `enable({ extensions })`, and on the API: `getNetworkId`, `getRewardAddresses`,
`getUsedAddresses`, `getUnusedAddresses`, `getChangeAddress`, `getBalance`
(`"00"`), `getUtxos` / `getCollateral` (`[]`), `getExtensions` (`[{ cip: 104 }]` once keys are granted, else `[]`),
`signData` and `signTx`. There is no chain behind it, so `submitTx` is refused with a plain
message.

`signTx(txHex, partialSign)` reads the transaction, shows who gets what (outputs back to
the wallet marked “back to you”) and the fee, and — on *Sign transaction* — signs the body
hash with every key the body's required signers name, found in any account of the active
wallet and the next one (an inbox, say). It returns the witness set. It signs simple payments
only, and needs the required signers, since it has no chain to look inputs up on; cardafin
always includes them. `submitTx` is refused: the site submits.

`signData(address, payloadHex)` signs the payload as it is (no hashing)
under a protected header `{ 1: -8, "address": <bytes> }`, with unprotected
`{ "hashed": false }`, and returns `{ signature: COSE_Sign1, key: COSE_Key }`.
`npm run test:interop` checks that its output is byte-for-byte what Emurgo's
cardano-message-signing produces for the same key, which is what real
wallets use.

Errors are CIP-30's: `{ code: -3 }` when a connection is refused, `{ code: 3 }`
(UserDeclined) when you reject a signature, `{ code: 1 }` for an address the
wallet holds no key for, `{ code: -4 }` when the key changed underneath a site.

## How it is built

```
manifest.json        MV3; content scripts on localhost only; "storage" permission only
background.js        chrome.* wiring: storage, approval windows, who sent a message
content/inject.js    page world: defines window.cardano.cardafinweb; holds nothing secret
content/bridge.js    isolated world: relays page ↔ background, decides nothing
ui/                  toolbar popup and approval window
lib/                 the wallet, with no browser in it — tested in Node
  service.js         the rules: what needs approval, which error a page gets
  cip30.js           addresses and signData (COSE_Sign1 + COSE_Key)
  keys.js            key formats
  ed25519.js         RFC 8032 signing, BigInt (Chrome < 137 has no WebCrypto Ed25519)
  blake2b.js cbor.js bech32.js bytes.js
test/                node:test suites, run by `npm test`
```

The background tells a page's request from the wallet's own pages by the
sender Chrome reports, never by what a message says about itself, so a page
can only ever reach the CIP-30 methods.

`lib/` shares no code with `src/`. The wallet stands in for a third-party
wallet, and one that reused the server's CBOR or hashing would agree with the
server's bugs instead of exposing them.

## Tests

```sh
node --test 'test-wallet/test/*.test.mjs'   # this module alone, nothing installed
npm run test:interop                        # against Emurgo's library (needs npm ci)
npm run test:e2e                            # loaded into Chromium, clicked through; and installed,
                                            # restarted plainly, still there (needs Playwright)
```
