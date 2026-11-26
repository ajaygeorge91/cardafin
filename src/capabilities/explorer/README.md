# explorer

A block explorer: the chain as anyone may see it. Transactions with their inputs resolved,
addresses, stake accounts, native assets and pools.

**Public chain data only.** Nothing here reads a profile, a session or the database, and no
route needs a sign-in. What a profile links to which wallet is private (see `accounts/`); an
explorer must never be the place that leaks it.

## Routes (all `GET`, all public)

| Route | Answers |
| --- | --- |
| `/v1/explorer/summary` | Epoch and progress, tip (block, slot), totals. |
| `/v1/explorer/txs?limit=&offset=` | Latest transactions, newest first. |
| `/v1/explorer/tx?hash=` | One transaction: time, epoch/block/slot, fee, size, inputs (with the transaction each came from), outputs (with what spent each), minted or burned tokens, certificates, and who paid whom. |
| `/v1/explorer/address?address=&limit=` | Kind, payment credential, stake address, balance, UTxOs, transactions with what each did to it. |
| `/v1/explorer/stake?address=&limit=` | Registered, pool, rewards, every used address with its balance, total, transactions, certificate history. |
| `/v1/explorer/asset?id=&limit=` | By unit or CIP-14 fingerprint: name, ticker, policy, decimals, supply, holders, mints and burns, transactions. |
| `/v1/explorer/assets` | Every asset, with supply and holder count. |
| `/v1/explorer/pools`, `/v1/explorer/pool?id=` | Pools (by id or ticker) with their delegators. |
| `/v1/explorer/search?q=` | A tx id, address, stake address, pool id, asset unit, fingerprint or policy id, ticker, name — or a test-network label. |

Lists are capped at 200 (`EXPLORER_LIMIT`). Something that is not on this network is a 404
`NOT_FOUND`; a server with no indexer wired answers 503 `NOT_CONFIGURED`.

## Where the data comes from

`ports/explorer.ts` (`ChainExplorer`), wired as `ChainPorts.explorer`. The test network
(`adapters/testnet/`) implements it in memory. A real-network adapter would answer the same
questions from an indexer — db-sync, Blockfrost or Koios — and give every `label` as `null`.

## Labels

The test network names its fixtures: "Grace · receive 3", "Café customer 2", "Test network
faucet". The page at `/explorer` shows them by default, with a switch to hide them and see
the chain as a stranger would. They are names of test fixtures, not of people using Cardafin.

## The page

`web/explorer.html` + `web/explorer.mjs`: `/explorer` (home), `?tx=`, `?address=`, `?stake=`,
`?asset=`, `?pool=`. Every id links to its own view.
