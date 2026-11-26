// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The test network's control panel, as an API: what the harness page at
// /testnet and the e2e tests use to look at the chain and change it.
// Development only — mounted by dev-server.ts, never by server.ts.
//
//   GET  /testnet/api/overview          epoch, totals, pools, every test wallet and account
//   GET  /testnet/api/users             every profile on this console: username, emails, wallets, balances
//   GET  /testnet/api/wallet?id=        one test wallet: every used address, by path
//   GET  /testnet/api/address?address=  one address: its UTxOs, and its path if it is a test wallet's
//   POST /testnet/api/fund              { address | rewardAddress | wallet+account+kind+role+index, ada, token?: { unit | ticker, quantity }, nft? }
//   POST /testnet/api/mint              { address | …, name, ticker?, decimals?, quantity, kind?: "token" | "nft", ada?, description? }
//   POST /testnet/api/empty             { address | … }
//   POST /testnet/api/delegate          { rewardAddress | wallet+account, pool: ticker | null }
//   POST /testnet/api/epoch             next epoch (pays rewards)
//   POST /testnet/api/reset             back to the seeded scenario
//
// What a wallet reads and submits through (the Cardafin Wallet's `dev`
// provider). These answer a chrome-extension:// origin (CORS), and no other
// route here does:
//
//   GET  /testnet/api/tip               { slot, epoch, time, block }
//   GET  /testnet/api/params            the core's ProtocolParams + keyDeposit, poolDeposit
//   POST /testnet/api/utxos             { addresses } -> { utxos }
//   GET  /testnet/api/account?stake=    { registered, poolId, rewards, drep, controlled, addresses }
//   POST /testnet/api/txs               { addresses, before?, limit? } -> { txs } (newest first, before: ms)
//   POST /testnet/api/submit            { cbor } -> { hash }, or 400 with the reason

import type { IncomingMessage, ServerResponse } from "node:http";

import type { Assets } from "../core/assets.ts";
import { assetNameToHex, lovelaceOf, nativeAssetsOf } from "../core/assets.ts";
import type { AddressKind, PaymentRole } from "../core/cip1852.ts";
/** The harness places addresses by path up to here (deriving more is slow and nothing needs it). */
const MAX_INDEX = 100;
import { BADGES, PLACEMENTS, POOLS, testWalletAccount } from "../adapters/testnet/scenario.ts";
import { parseBip32PublicKey } from "../core/bip32.ts";
import { AccountAddresses } from "../core/cip1852.ts";
import { encodeBaseAddress, parseAddress } from "../core/address.ts";
import { accountKeyBech32 } from "../core/account-key.ts";
import { blake2b224 } from "../core/blake2b.ts";
import { bytesToHex, utf8Bytes } from "../core/assets.ts";
import { unitFingerprint } from "../core/fingerprint.ts";
import { TEST_WALLETS } from "../adapters/testnet/test-wallets.ts";
import type { Testnet } from "../adapters/testnet/testnet.ts";
import type { SqlDatabase } from "../ports/database.ts";
import { CONWAY_DEFAULT_PARAMS } from "../core/fees.ts";
import { POOL_DEPOSIT, STAKE_KEY_DEPOSIT } from "../adapters/testnet/testnet.ts";

/** The routes a wallet extension may call from its own origin. */
export const WALLET_ROUTES: ReadonlySet<string> = new Set(["/testnet/api/tip", "/testnet/api/params", "/testnet/api/utxos", "/testnet/api/account", "/testnet/api/txs", "/testnet/api/submit"]);

/** An extension's origin, or undefined: the only cross-origin caller the dev routes answer. */
export function extensionOrigin(req: IncomingMessage): string | undefined {
  const origin = req.headers.origin;
  return typeof origin === "string" && /^chrome-extension:\/\/[a-p]{32}$/.test(origin) ? origin : undefined;
}

export type TestnetHandle = { get(): Testnet; reset(): Testnet; db?: SqlDatabase };

class HarnessError extends Error {}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));
}

async function readJson(req: IncomingMessage, maxBytes = 16 * 1024): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > maxBytes) throw new HarnessError("body too large");
    chunks.push(chunk as Buffer);
  }
  if (size === 0) return {};
  const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new HarnessError("body must be a JSON object");
  return parsed as Record<string, unknown>;
}

type Position = { wallet: string; walletName: string; account: number; kind: AddressKind; role: PaymentRole; index: number; path: string };

/** address → where it sits in a test wallet, for every wallet, account in use, kind, role, index < 100. */
let positions: Map<string, Position> | undefined;
function positionIndex(): Map<string, Position> {
  if (!positions) {
    positions = new Map();
    for (const w of TEST_WALLETS) {
      for (const a of w.accounts.slice(0, Math.max(w.accountsInUse, 1))) {
        const derived = testWalletAccount(w.id, a.index);
        for (const kind of ["base", "enterprise"] as const) {
          for (const role of ["external", "internal"] as const) {
            for (const d of derived.range(kind, role, 0, MAX_INDEX)) {
              positions.set(d.address, { wallet: w.id, walletName: w.name, account: a.index, kind, role, index: d.index, path: d.path });
            }
          }
        }
      }
    }
  }
  return positions;
}

function addressFrom(body: Record<string, unknown>): string {
  if (typeof body["address"] === "string" && body["address"] !== "") return body["address"];
  const { wallet, account = 0, kind = "base", role = "external", index = 0 } = body as Record<string, unknown>;
  if (typeof wallet !== "string") throw new HarnessError("pass an address, or wallet (+ account, kind, role, index)");
  if (kind !== "base" && kind !== "enterprise") throw new HarnessError('kind is "base" or "enterprise"');
  if (role !== "external" && role !== "internal") throw new HarnessError('role is "external" or "internal"');
  if (!Number.isInteger(account) || !Number.isInteger(index) || (index as number) < 0 || (index as number) >= 2 ** 31) {
    throw new HarnessError("account and index are whole numbers");
  }
  try {
    return testWalletAccount(wallet, account as number).address(kind, role, index as number).address;
  } catch {
    throw new HarnessError(`no test wallet "${wallet}" account ${String(account)}`);
  }
}

function rewardFrom(body: Record<string, unknown>): string {
  if (typeof body["rewardAddress"] === "string") return body["rewardAddress"];
  const { wallet, account = 0 } = body as Record<string, unknown>;
  if (typeof wallet !== "string" || !Number.isInteger(account)) throw new HarnessError("pass rewardAddress, or wallet (+ account)");
  try {
    return testWalletAccount(wallet, account as number).rewardAddress;
  } catch {
    throw new HarnessError(`no test wallet "${wallet}" account ${String(account)}`);
  }
}

function holdingView(assets: Assets) {
  const native = nativeAssetsOf(assets);
  return { lovelace: lovelaceOf(assets), assets: native, tokens: Object.keys(native).length };
}

let minted = 0;

/**
 * An address of one stake account, to fund it: its next unused receive
 * address when a profile holds its account key, else one it already uses.
 */
async function addressOfAccount(rewardAddress: string, testnet: Testnet, db: SqlDatabase | undefined): Promise<string> {
  const [row] = db ? await db.query<{ account_key: string | null; account_index: number | null }>("SELECT account_key, account_index FROM stake_accounts WHERE reward_address = $1 AND account_key IS NOT NULL LIMIT 1", [rewardAddress]) : [];
  if (row?.account_key) {
    const key = parseBip32PublicKey(row.account_key);
    if (key.ok) {
      const derived = new AccountAddresses(key.value, Number(row.account_index ?? 0), 0);
      for (let i = 0; i < 100; i++) {
        const a = derived.address("base", "external", i).address;
        if (!(await testnet.isUsed(a))) return a;
      }
    }
  }
  const used = await testnet.getAccountAddresses(rewardAddress).catch(() => []);
  if (used[0]) return used[0];
  // A single key (the test wallet's "import a key"): it is both the stake and the payment key,
  // so its base address is that key twice — which the test wallet can spend from.
  const parsed = parseAddress(rewardAddress);
  if (parsed.ok && parsed.value.kind === "reward" && parsed.value.stakeCredentialHex) {
    const base = encodeBaseAddress(0, parsed.value.stakeCredentialHex, parsed.value.stakeCredentialHex);
    if (base.ok) return base.value;
  }
  throw new HarnessError("that is not a stake address");
}

type UserRow = { id: string; created_at: number; username: string | null; display_name: string | null };
type CredentialRow = { account_id: string; kind: string; ref: string; label: string | null; linked_at: number; last_used_at: number | null };
type GroupRow = { id: string; owner_id: string; name: string; kind: string | null };
type StakeRow = { owner_id: string; group_id: string; reward_address: string; account_index: number | null; account_key: string | null };
type SessionRow = { account_id: string; n: number; last: number | null };

/**
 * Every profile on this console, as the harness shows it — including emails,
 * which no production page ever lists. Read straight from the tables: this
 * is a development tool, not a module.
 */
async function users(db: SqlDatabase, testnet: Testnet) {
  const [accounts, credentials, groups, stakes, sessions] = await Promise.all([
    db.query<UserRow>("SELECT a.id, a.created_at, p.username, p.display_name FROM accounts a LEFT JOIN profiles p ON p.account_id = a.id ORDER BY a.created_at"),
    db.query<CredentialRow>("SELECT account_id, kind, ref, label, linked_at, last_used_at FROM account_credentials ORDER BY linked_at"),
    db.query<GroupRow>("SELECT id, owner_id, name, kind FROM wallet_groups ORDER BY created_at"),
    db.query<StakeRow>("SELECT owner_id, group_id, reward_address, account_index, account_key FROM stake_accounts"),
    db.query<SessionRow>("SELECT account_id, COUNT(*) AS n, MAX(issued_at) AS last FROM sessions WHERE expires_at > $1 GROUP BY account_id", [Date.now()]),
  ]);
  const testAccount = new Map<string, string>();
  const testPosition = new Map<string, { wallet: string; account: number }>();
  for (const w of TEST_WALLETS) {
    for (const a of w.accounts) {
      testAccount.set(a.rewardAddress, `${w.name} · account ${a.index}`);
      testPosition.set(a.rewardAddress, { wallet: w.id, account: a.index });
    }
  }
  // A test wallet's account: every address of it (enterprise ones too), as the app adds them up.
  // Anyone else's: what its stake address can see.
  const holdings = testnet.holdings();
  const pos = positionIndex();
  const balance = async (reward: string) => {
    const t = testPosition.get(reward);
    if (t) {
      let total = 0n;
      for (const [address, assets] of holdings) {
        const p = pos.get(address);
        if (p?.wallet === t.wallet && p.account === t.account) total += lovelaceOf(assets);
      }
      return total;
    }
    const detail = await testnet.stakeDetail(reward, 1);
    return detail ? lovelaceOf(detail.total) : 0n;
  };
  return Promise.all(accounts.map(async (a) => {
    const mine = credentials.filter((c) => c.account_id === a.id);
    const wallets = await Promise.all(groups.filter((g) => g.owner_id === a.id).map(async (g) => {
      const accts = await Promise.all(stakes.filter((s) => s.group_id === g.id).map(async (s) => ({
        rewardAddress: s.reward_address,
        accountIndex: s.account_index === null ? null : Number(s.account_index),
        hasKey: s.account_key !== null,
        linked: mine.some((c) => c.kind === "wallet" && c.ref === s.reward_address),
        testWallet: testAccount.get(s.reward_address) ?? null,
        lovelace: await balance(s.reward_address),
      })));
      return { id: g.id, name: g.name, kind: g.kind, accounts: accts, lovelace: accts.reduce((n, x) => n + x.lovelace, 0n) };
    }));
    const session = sessions.find((x) => x.account_id === a.id);
    return {
      accountId: a.id,
      username: a.username,
      displayName: a.display_name,
      createdAt: Number(a.created_at),
      emails: mine.filter((c) => c.kind === "email").map((c) => c.ref),
      signInWallets: mine.filter((c) => c.kind === "wallet").map((c) => ({ rewardAddress: c.ref, label: c.label, testWallet: testAccount.get(c.ref) ?? null })),
      lastUsedAt: mine.reduce<number | null>((m, c) => (c.last_used_at !== null && (m === null || Number(c.last_used_at) > m) ? Number(c.last_used_at) : m), null),
      activeSessions: session ? Number(session.n) : 0,
      wallets,
      lovelace: wallets.reduce((n, w) => n + w.lovelace, 0n),
    };
  }));
}

const stringList = (v: unknown, what: string, max: number): string[] => {
  if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) throw new HarnessError(`${what} is a list of strings`);
  if (v.length > max) throw new HarnessError(`at most ${max} ${what} at once`);
  return v as string[];
};

/** The wallet's routes: true when answered. */
async function walletRoute(req: IncomingMessage, res: ServerResponse, urlPath: string, url: URL, method: string, testnet: Testnet): Promise<boolean> {
  if (method === "GET" && urlPath === "/testnet/api/tip") {
    send(res, 200, testnet.tip());
    return true;
  }
  if (method === "GET" && urlPath === "/testnet/api/params") {
    send(res, 200, { ...CONWAY_DEFAULT_PARAMS, keyDeposit: Number(STAKE_KEY_DEPOSIT), poolDeposit: Number(POOL_DEPOSIT) });
    return true;
  }
  if (method === "GET" && urlPath === "/testnet/api/account") {
    const stake = url.searchParams.get("stake") ?? "";
    const parsed = parseAddress(stake);
    if (!parsed.ok || parsed.value.kind !== "reward") throw new HarnessError("stake: a stake address (stake_test1…)");
    send(res, 200, testnet.stakeAccountView(parsed.value.bech32));
    return true;
  }
  if (method !== "POST") return false;
  if (urlPath === "/testnet/api/submit") {
    const body = await readJson(req, 64 * 1024 * 2 + 1024);
    const cbor = body["cbor"];
    if (typeof cbor !== "string" || !/^([0-9a-fA-F]{2})+$/.test(cbor)) throw new HarnessError("cbor: the signed transaction, in hex");
    const r = await testnet.submitTx(Uint8Array.from(Buffer.from(cbor, "hex")));
    if (!r.ok) {
      send(res, 400, { error: { code: r.error.code, message: r.error.message, ...(r.error.details !== undefined ? { details: r.error.details } : {}) } });
      return true;
    }
    send(res, 200, { hash: r.value.txHash });
    return true;
  }
  const body = await readJson(req, 256 * 1024);
  if (urlPath === "/testnet/api/utxos") {
    const addresses = stringList(body["addresses"], "addresses", 1000);
    const batch = await testnet.getUtxosBatch(addresses);
    send(res, 200, { utxos: [...batch.values()].flat() });
    return true;
  }
  if (urlPath === "/testnet/api/txs") {
    const addresses = stringList(body["addresses"], "addresses", 1000);
    const before = body["before"];
    const limit = body["limit"];
    if (before !== undefined && before !== null && !Number.isFinite(before)) throw new HarnessError("before: a time in ms");
    if (limit !== undefined && !Number.isInteger(limit)) throw new HarnessError("limit: a whole number");
    send(res, 200, { txs: testnet.history(addresses, { ...(typeof before === "number" ? { before } : {}), ...(typeof limit === "number" ? { limit } : {}) }) });
    return true;
  }
  return false;
}

export async function handleTestnetApi(req: IncomingMessage, res: ServerResponse, urlPath: string, handle: TestnetHandle): Promise<void> {
  const testnet = handle.get();
  const url = new URL(req.url ?? "/", "http://localhost");
  const method = req.method ?? "GET";
  const origin = extensionOrigin(req);
  if (WALLET_ROUTES.has(urlPath) && origin) {
    res.setHeader("access-control-allow-origin", origin);
    res.setHeader("vary", "origin");
    if (method === "OPTIONS") {
      res.writeHead(204, { "access-control-allow-methods": "GET, POST", "access-control-allow-headers": "content-type", "access-control-max-age": "600" });
      res.end();
      return;
    }
  }
  try {
    if (WALLET_ROUTES.has(urlPath) && (await walletRoute(req, res, urlPath, url, method, testnet))) return;
    if (method === "GET" && urlPath === "/testnet/api/overview") {
      const holdings = testnet.holdings();
      const pos = positionIndex();
      const wallets = await Promise.all(
        TEST_WALLETS.map(async (w) => ({
          id: w.id,
          name: w.name,
          color: w.color,
          description: w.description,
          accounts: await Promise.all(
            w.accounts.slice(0, Math.max(w.accountsInUse, 1)).map(async (a) => {
              let lovelace = 0n;
              let addresses = 0;
              for (const [address, assets] of holdings) {
                const p = pos.get(address);
                if (p?.wallet === w.id && p.account === a.index) {
                  lovelace += lovelaceOf(assets);
                  addresses += 1;
                }
              }
              const stake = await testnet.getStakeAccount(a.rewardAddress);
              const key = parseBip32PublicKey(a.accountPublicKeyHex);
              return {
                index: a.index,
                rewardAddress: a.rewardAddress,
                accountKey: key.ok ? accountKeyBech32(key.value) : null,
                lovelace,
                addressesUsed: addresses,
                registered: stake.registered,
                pool: POOLS.find((p) => p.poolId === stake.poolId)?.ticker ?? null,
                rewardsLovelace: stake.rewardsLovelace,
              };
            }),
          ),
        })),
      );
      const pools = await testnet.listPools();
      const delegators = new Map<string, number>();
      for (const w of wallets) for (const a of w.accounts) if (a.pool) delegators.set(a.pool, (delegators.get(a.pool) ?? 0) + 1);
      send(res, 200, {
        summary: testnet.summary(),
        pools: pools.map((p) => ({ ...p, testDelegators: delegators.get(p.ticker) ?? 0 })),
        wallets,
        placements: PLACEMENTS.filter((p) => p.note).map((p) => ({ wallet: p.wallet, account: p.account, kind: p.kind, role: p.role, index: p.index, note: p.note })),
        tokens: testnet.registeredAssets().filter((t) => t.kind === "token").map((t) => ({ ticker: t.ticker, name: t.name, unit: t.unit, decimals: t.decimals })),
        assets: testnet.registeredAssets().map((t) => ({ ticker: t.ticker, name: t.name, unit: t.unit, decimals: t.decimals, kind: t.kind })),
        transactions: testnet.transactions(12).map((t) => ({
          txHash: t.txHash,
          at: t.at,
          kind: t.kind,
          inputs: t.inputs,
          fee: t.fee,
          outputs: t.outputs.map((o) => ({ address: o.address, position: positionIndex().get(o.address) ?? null, ...holdingView(o.assets) })),
        })),
      });
      return;
    }

    if (method === "GET" && urlPath === "/testnet/api/users") {
      send(res, 200, { users: handle.db ? await users(handle.db, testnet) : [] });
      return;
    }

    if (method === "GET" && urlPath === "/testnet/api/wallet") {
      const id = url.searchParams.get("id") ?? "";
      const wallet = TEST_WALLETS.find((w) => w.id === id);
      if (!wallet) throw new HarnessError(`no test wallet "${id}"`);
      const pos = positionIndex();
      const rows = [...testnet.holdings()]
        .map(([address, assets]) => ({ address, position: pos.get(address), ...holdingView(assets) }))
        .filter((r) => r.position?.wallet === id)
        .sort((a, b) => a.position!.account - b.position!.account || a.position!.kind.localeCompare(b.position!.kind) || a.position!.role.localeCompare(b.position!.role) || a.position!.index - b.position!.index);
      send(res, 200, { wallet: { id: wallet.id, name: wallet.name, description: wallet.description }, addresses: rows });
      return;
    }

    if (method === "GET" && urlPath === "/testnet/api/address") {
      const address = url.searchParams.get("address") ?? "";
      const utxos = (await testnet.getUtxosBatch([address])).get(address) ?? [];
      send(res, 200, { address, used: await testnet.isUsed(address), position: positionIndex().get(address) ?? null, utxos });
      return;
    }

    if (method !== "POST") throw new HarnessError(`${method} ${urlPath} is not a harness action`);
    const body = await readJson(req);

    switch (urlPath) {
      case "/testnet/api/fund": {
        const address = typeof body["rewardAddress"] === "string" ? await addressOfAccount(body["rewardAddress"], testnet, handle.db) : addressFrom(body);
        const ada = Number(body["ada"] ?? 0);
        if (!Number.isFinite(ada) || ada < 0 || ada > 45_000_000_000) throw new HarnessError("ada must be a number ≥ 0");
        const assets: Assets = { lovelace: BigInt(Math.round(ada * 1_000_000)) };
        const token = body["token"] as { ticker?: string; unit?: string; quantity?: number } | undefined;
        if (token) {
          const known = testnet.registeredAssets();
          const t = known.find((x) => (token.unit !== undefined && x.unit === token.unit) || (token.ticker !== undefined && x.ticker === token.ticker));
          if (!t) throw new HarnessError("token: give the unit or ticker of an asset this network knows (mint one first)");
          const q = Number(token.quantity ?? 1);
          if (!Number.isFinite(q) || q <= 0) throw new HarnessError("token.quantity must be a number > 0");
          assets[t.unit] = BigInt(Math.round(q * 10 ** t.decimals));
        }
        if (body["nft"]) {
          minted += 1;
          const name = `HarnessBadge${String(minted).padStart(3, "0")}`;
          const hex = assetNameToHex(name);
          if (!hex.ok) throw hex.error;
          const base = BADGES[0]!;
          const unit = base.policyId + hex.value;
          testnet.registerAsset({ ...base, unit, assetNameHex: hex.value, name, description: "Minted from the harness." });
          assets[unit] = 1n;
        }
        if (assets["lovelace"] === 0n && Object.keys(assets).length === 1) throw new HarnessError("nothing to send: give ada, a token or nft: true");
        const utxo = testnet.fund(address, assets);
        send(res, 200, { utxo, position: positionIndex().get(address) ?? null });
        return;
      }
      case "/testnet/api/mint": {
        const address = addressFrom(body);
        const name = typeof body["name"] === "string" ? body["name"].trim() : "";
        if (!/^[\x20-\x7e]{1,32}$/.test(name)) throw new HarnessError("name: 1–32 plain characters (it becomes the asset name)");
        const kind = body["kind"] === "nft" ? "nft" : "token";
        const ticker = typeof body["ticker"] === "string" && body["ticker"].trim() !== "" ? body["ticker"].trim().toUpperCase() : null;
        if (ticker !== null && !/^[A-Z0-9]{1,9}$/.test(ticker)) throw new HarnessError("ticker: up to 9 letters or digits");
        const decimals = kind === "nft" ? 0 : Number(body["decimals"] ?? 0);
        if (!Number.isInteger(decimals) || decimals < 0 || decimals > 12) throw new HarnessError("decimals: a whole number 0–12");
        const quantity = kind === "nft" ? 1 : Number(body["quantity"] ?? 0);
        if (!Number.isFinite(quantity) || quantity <= 0 || quantity > 1e15) throw new HarnessError("quantity must be a number > 0");
        const units = BigInt(Math.round(quantity * 10 ** decimals));
        if (units <= 0n) throw new HarnessError("quantity is less than one unit at these decimals");
        const ada = Number(body["ada"] ?? 2);
        if (!Number.isFinite(ada) || ada < 0 || ada > 1_000_000) throw new HarnessError("ada must be a number ≥ 0");
        const hex = assetNameToHex(name);
        if (!hex.ok) throw new HarnessError(hex.error.message);
        // One policy per ticker (or name): minting more of the same token adds to its supply.
        const policyId = bytesToHex(blake2b224(utf8Bytes(`cardafin-testnet-policy-harness-${ticker ?? name}`)));
        const unit = policyId + hex.value;
        const existing = testnet.registeredAssets().find((a) => a.unit === unit);
        const description = typeof body["description"] === "string" && body["description"].trim() !== "" ? body["description"].trim().slice(0, 200) : "Minted from the test network harness.";
        if (!existing) {
          testnet.registerAsset({ unit, policyId, assetNameHex: hex.value, name, ticker: kind === "nft" ? null : ticker, decimals, kind, image: kind === "nft" ? (BADGES[0]!.image ?? null) : null, description });
        } else if (existing.kind === "nft") {
          throw new HarnessError(`${name} is an NFT that already exists: there is only ever one`);
        }
        const assets: Assets = { lovelace: BigInt(Math.round(ada * 1_000_000)), [unit]: units };
        const utxo = testnet.fund(address, assets, { note: "Minted from the test network harness: the faucet pays the ada, the tokens are new." });
        send(res, 200, { utxo, unit, policyId, fingerprint: unitFingerprint(unit), position: positionIndex().get(address) ?? null });
        return;
      }
      case "/testnet/api/empty": {
        const address = addressFrom(body);
        send(res, 200, { address, taken: testnet.empty(address) });
        return;
      }
      case "/testnet/api/delegate": {
        const reward = rewardFrom(body);
        const ticker = body["pool"];
        const pool = ticker === null ? null : POOLS.find((p) => p.ticker === ticker);
        if (pool === undefined) throw new HarnessError(`pool is one of ${POOLS.map((p) => p.ticker).join(", ")}, or null`);
        const done = await testnet.delegate(reward, pool?.poolId ?? null);
        if (!done.ok) throw new HarnessError(done.error.message);
        send(res, 200, done.value);
        return;
      }
      case "/testnet/api/epoch":
        send(res, 200, { epoch: testnet.nextEpoch() });
        return;
      case "/testnet/api/reset":
        send(res, 200, { summary: handle.reset().summary() });
        return;
      default:
        throw new HarnessError(`no harness action ${urlPath}`);
    }
  } catch (e) {
    if (e instanceof HarnessError || e instanceof SyntaxError) {
      send(res, 400, { error: { code: "INVALID_REQUEST", message: e.message } });
      return;
    }
    const message = e instanceof Error ? e.message : String(e);
    send(res, 400, { error: { code: "INVALID_REQUEST", message } });
  }
}
