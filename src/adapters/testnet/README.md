# The test network

A Cardano stand-in in memory, for the dev console, the e2e tests, the harness page at
http://localhost:8787/testnet and the explorer at http://localhost:8787/explorer. It
implements the read ports a real network adapter does — `AccountReader`, `StakeReader`,
`AssetInfoReader`, `ChainExplorer` — plus `StakeDelegator` and `TxSubmitter`, so the modules
above it cannot tell the difference.

It models UTxOs and every address that ever held one; **every transaction**, with its inputs
resolved and what later spent each output; time as Preview has it — **one-day epochs**, a slot
a second, a block about every 20 slots — with epochs following the clock (epoch 500 is the
day the network was seeded) and each epoch that ends paying rewards; stake registration and
delegation certificates; pools; asset metadata, **minting and burning**, and supply; and
**payments**: a signed transaction is checked as the ledger would — the coins it spends exist
and are unspent, every key that must sign did (Ed25519 over the body hash), value is
conserved, the fee and each output's min-ada are enough — then applied. Not scripts or
validity intervals. Funds from nowhere come from the **faucet**, a harness command, and every
such record says so.

## The scenario (`scenario.ts`)

Ten test wallets, whose recovery phrases live in `test-wallet/fixtures/` (the extension loads
them) and whose public keys live in `test-wallets.ts` (this seeds from them).

The first six have funds **placed on purpose** (`PLACEMENTS`, which tests rely on):

| Wallet | What it tests |
|---|---|
| **Alice** | everyday: two stake accounts (STAR, BLUE), ADA and tokens on receive and change addresses, one enterprise address |
| **Bob** | NFT collector: deeds #1–#20 on receive 0–19, **#21 hidden at receive 57**; not staked |
| **Carol** | enterprise addresses 0–9, **one hidden at enterprise 33** (past a gap of 23), and **enterprise change 4**; GOLD |
| **Dave** | brand new: nothing |
| **Erin** | four accounts in four pools (STAR, BLUE, GOLD, **FULL — oversaturated**); enterprise **20 (gap of 19: found)** and **41 (gap of 20: not)**; receive 5 **used, then emptied** (she spent it on a coffee at Heidi's) |
| **Frank** | deep: **receive 50 and 99, change 75, enterprise 99** |

The other four **lead lives** over the last fourteen days — about a hundred transactions,
built with the same transaction builder the app uses (real fees, min-ada, change), a fresh
receive address for every payment and change to the next change address, as wallets do:

| Wallet | Story |
|---|---|
| **Grace** | freelancer: paid by two clients (outsiders) and by Ivan in DRIP; pays rent weekly; moves savings to **account 1**; pays into Judy's savings; coffee at Heidi's. GOLD (account 0), STAR (account 1) |
| **Heidi** | café: two to four small payments a day (Grace, Ivan, three customers, Erin once), a weekly payment to her supplier, a 100 ₳ float. ECO |
| **Ivan** | token trader: **minted IVN** (2 decimals) and two artworks, airdropped IVN, trades DRIP and PLOT, **burned** 10,000 IVN. BLUE |
| **Judy** | saver: only receives, on **enterprise addresses** (account 0), plus one token payment to account 1; never staked |

Outsiders — two clients, a landlord, a supplier, three café customers — are plain key
addresses nobody holds the key to. The history is deterministic: the same transactions with
the same hashes every time it is seeded; only the times move with the clock.

Pools: STAR, BLUE, GOLD, ECO, FULL (112% saturated), BYE (retiring at epoch 503). Assets:
DRIP (6 decimals), PLOT, IVN (2 decimals), 21 Plotmap deed NFTs, two badges and Ivan's two
artworks, with generated artwork.

**Names.** The explorer can show the network's own names for its fixtures — "Grace · receive
3", "Café customer 2", "Test network faucet" — with a switch to hide them.

**Saved across restarts.** `npm run console` saves the chain to `.data/testnet.json` after
every change and restores it on start, so payments made in the app survive a restart. Reset
(or a new `SCENARIO_VERSION`) seeds it afresh.

## Changing the chain

The harness page, or its API (`src/http/testnet-api.ts`, development only): fund any address
or any test wallet path with ADA, any token the network knows or a fresh NFT; **mint** a new
token or NFT (name, ticker, decimals, quantity) to any address; empty an address (back to the
faucet, its tokens burned); delegate without a signature; next epoch (pays rewards, less in an
oversaturated pool); reset to the scenario. The page also lists each test account's public
key (`acct_xvk1…`) with a Copy button.

```sh
curl -s localhost:8787/testnet/api/fund -H 'content-type: application/json' \
  -d '{"wallet":"frank","account":0,"kind":"base","role":"external","index":60,"ada":60}'
```

```sh
curl -s localhost:8787/testnet/api/mint -H 'content-type: application/json' \
  -d '{"wallet":"grace","name":"GraceCoin","ticker":"GRC","decimals":2,"quantity":5000}'
```

Put test wallets on a profile of the running console, through the API as a person would
(email code from the test inbox, a signed link message, the account keys shared):

```sh
npm run testnet:link -- --email you@example.com --wallets grace,heidi,ivan
```

Regenerate the wallets (new phrases only with `--new`): `node scripts/test-wallets.mjs`.
