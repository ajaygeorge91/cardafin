// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Wallet management routes. All but the pool list need a session: a
// profile's wallets are shown to their owner only.

import { CardafinError } from "../../core/errors.ts";
import type { Result } from "../../core/result.ts";
import type { DataSignature } from "../../ports/identity.ts";
import type { CapabilityContext, CapabilityRoute } from "../types.ts";
import { TRACK_MAX } from "./discover.ts";
import { AccountsService } from "./service.ts";
import { PaymentsService } from "./payments.ts";
import type { Recipient } from "./payments.ts";
import { SqlPaymentStore } from "./payments-store.ts";
import { SqlWalletStore, TRACK_CHAINS } from "./store.ts";

function unwrap<T>(result: Result<T>): T {
  if (!result.ok) throw result.error;
  return result.value;
}

function closed(body: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new CardafinError("INVALID_REQUEST", "body must be a JSON object");
  }
  const unknown = Object.keys(body).filter((k) => !allowed.includes(k));
  if (unknown.length > 0) throw new CardafinError("INVALID_REQUEST", `unknown field(s): ${unknown.join(", ")}`, { allowed });
  return body as Record<string, unknown>;
}

function text(body: Record<string, unknown>, key: string, required = true): string | undefined {
  const v = body[key];
  if (v === undefined && !required) return undefined;
  if (typeof v !== "string" || v === "") throw new CardafinError("INVALID_REQUEST", `${key} must be a string`, { field: key });
  return v;
}

function stakeAddress(body: Record<string, unknown>): string {
  const v = text(body, "rewardAddress")!;
  if (!/^stake(_test)?1[0-9a-z]{20,120}$/.test(v)) throw new CardafinError("INVALID_REQUEST", "rewardAddress must be a stake address", { field: "rewardAddress" });
  return v;
}

function accountIndex(v: unknown, field: string): number | undefined {
  if (v === undefined || v === null) return undefined;
  if (!Number.isInteger(v) || (v as number) < 0 || (v as number) >= 2 ** 31) {
    throw new CardafinError("INVALID_REQUEST", `${field} must be a whole number 0 … 2^31-1`, { field });
  }
  return v as number;
}

function signature(v: unknown): DataSignature {
  const hex = (x: unknown) => typeof x === "string" && /^([0-9a-fA-F]{2}){1,4096}$/.test(x);
  if (typeof v !== "object" || v === null || !hex((v as DataSignature).signature) || !hex((v as DataSignature).key)) {
    throw new CardafinError("INVALID_REQUEST", "signature must be the CIP-30 DataSignature { signature, key }", { field: "signature" });
  }
  return { signature: (v as DataSignature).signature.toLowerCase(), key: (v as DataSignature).key.toLowerCase() };
}

export function accountsRoutes(ctx: CapabilityContext): CapabilityRoute[] {
  let service: AccountsService | undefined;
  let paymentsService: PaymentsService | undefined;
  const accounts = (): AccountsService => {
    if (!service && ctx.db && ctx.accounts && ctx.chain) {
      const paymentStore = new SqlPaymentStore(ctx.db);
      service = new AccountsService({
        store: new SqlWalletStore(ctx.db),
        links: ctx.accounts,
        chain: ctx.chain,
        ...(ctx.identity ? { identity: ctx.identity } : {}),
        network: ctx.network,
        clock: ctx.clock,
        payments: paymentStore,
      });
      paymentsService = new PaymentsService({
        payments: paymentStore,
        accounts: service,
        links: ctx.accounts,
        ...(ctx.people ? { people: ctx.people } : {}),
        chain: ctx.chain,
        ...(ctx.mailer ? { mailer: ctx.mailer } : {}),
        network: ctx.network,
        clock: ctx.clock,
      });
    }
    if (!service) throw new CardafinError("NOT_CONFIGURED", "wallet management needs a database and a chain to read, which this server was started without");
    return service;
  };
  const payments = (): PaymentsService => {
    accounts();
    return paymentsService!;
  };
  const recipient = (v: unknown): Recipient => {
    const r = closed(v, ["username", "email", "address", "account"]);
    const keys = Object.keys(r);
    if (keys.length !== 1) throw new CardafinError("INVALID_REQUEST", "to is one of { username }, { email }, { address } or { account } (one of your own stake addresses)", { field: "to" });
    return { [keys[0]!]: text(r, keys[0]!) } as Recipient;
  };
  const done = { status: 200, body: { ok: true } };

  return [
    {
      method: "GET",
      path: "/accounts/wallets",
      access: "session",
      handler: async ({ session }) => ({ status: 200, body: await accounts().overview(session!) }),
    },
    {
      method: "GET",
      path: "/accounts/wallet",
      access: "session",
      handler: async ({ session, query }) => {
        const id = query.get("id");
        if (!id) throw new CardafinError("INVALID_REQUEST", "pass ?id= (a wallet id from /v1/accounts/wallets)", { field: "id" });
        return { status: 200, body: unwrap(await accounts().wallet(session!, id)) };
      },
    },
    {
      method: "GET",
      path: "/accounts/tracked",
      access: "session",
      handler: async ({ session }) => ({ status: 200, body: await accounts().tracked(session!) }),
    },
    {
      method: "POST",
      path: "/accounts/wallets/connect",
      access: "session",
      handler: async ({ session, body }) => {
        const b = closed(body, ["rewardAddress", "accounts", "walletName", "walletApp"]);
        const list = b["accounts"] ?? [];
        if (!Array.isArray(list) || list.length > 50) throw new CardafinError("INVALID_REQUEST", "accounts must be a list (at most 50) of { publicKeyHex, index? }", { field: "accounts" });
        const shared = list.map((a, i) => {
          const entry = closed(a, ["publicKeyHex", "index"]);
          const index = accountIndex(entry["index"], `accounts[${i}].index`);
          return { publicKeyHex: text(entry, "publicKeyHex")!, ...(index !== undefined ? { index } : {}) };
        });
        const walletName = text(b, "walletName", false);
        const walletApp = text(b, "walletApp", false);
        return {
          status: 200,
          body: unwrap(
            await accounts().connect(session!, {
              rewardAddress: stakeAddress(b),
              accounts: shared,
              ...(walletName !== undefined ? { walletName } : {}),
              ...(walletApp !== undefined ? { walletApp: walletApp.slice(0, 40) } : {}),
            }),
          ),
        };
      },
    },
    {
      method: "POST",
      path: "/accounts/keys",
      access: "session",
      handler: async ({ session, body }) => {
        const b = closed(body, ["key", "accountIndex", "walletName"]);
        if (typeof b["key"] !== "string" || b["key"].length > 1000) throw new CardafinError("INVALID_REQUEST", "key must be an account public key (acct_xvk1…, xpub1… or 128 hex)", { field: "key" });
        const index = accountIndex(b["accountIndex"], "accountIndex");
        const walletName = text(b, "walletName", false);
        return {
          status: 200,
          body: unwrap(
            await accounts().addKey(session!, {
              key: b["key"],
              ...(index !== undefined ? { accountIndex: index } : {}),
              ...(walletName !== undefined ? { walletName } : {}),
            }),
          ),
        };
      },
    },
    {
      method: "POST",
      path: "/accounts/stake-accounts",
      access: "session",
      handler: async ({ session, body }) => {
        const b = closed(body, ["rewardAddress", "accountPublicKeyHex", "accountIndex", "walletName"]);
        const index = accountIndex(b["accountIndex"], "accountIndex");
        const name = text(b, "walletName", false);
        const key = text(b, "accountPublicKeyHex", false);
        return {
          status: 200,
          body: unwrap(
            await accounts().register(session!, {
              rewardAddress: stakeAddress(b),
              ...(key !== undefined ? { accountPublicKeyHex: key } : {}),
              ...(index !== undefined ? { accountIndex: index } : {}),
              ...(name !== undefined ? { walletName: name.slice(0, 40) } : {}),
            }),
          ),
        };
      },
    },
    {
      method: "POST",
      path: "/accounts/stake-accounts/activate",
      access: "session",
      handler: async ({ session, body }) => {
        unwrap(await accounts().activate(session!, stakeAddress(closed(body, ["rewardAddress"]))));
        return done;
      },
    },
    {
      method: "POST",
      path: "/accounts/stake-accounts/forget-key",
      access: "session",
      handler: async ({ session, body }) => ({ status: 200, body: unwrap(await accounts().forgetKey(session!, stakeAddress(closed(body, ["rewardAddress"])))) }),
    },
    {
      method: "POST",
      path: "/accounts/stake-accounts/remove",
      access: "session",
      handler: async ({ session, body }) => {
        unwrap(await accounts().remove(session!, stakeAddress(closed(body, ["rewardAddress"]))));
        return done;
      },
    },
    {
      method: "POST",
      path: "/accounts/wallet/rename",
      access: "session",
      handler: async ({ session, body }) => {
        const b = closed(body, ["id", "name"]);
        unwrap(await accounts().rename(session!, text(b, "id")!, text(b, "name")!));
        return done;
      },
    },
    {
      method: "POST",
      path: "/accounts/wallet/kind",
      access: "session",
      handler: async ({ session, body }) => {
        const b = closed(body, ["id", "kind", "label"]);
        const kind = b["kind"];
        if (kind !== null && typeof kind !== "string") throw new CardafinError("INVALID_REQUEST", "kind must be a string or null", { field: "kind" });
        const label = text(b, "label", false);
        unwrap(await accounts().setKind(session!, text(b, "id")!, kind as string | null, label));
        return done;
      },
    },
    {
      method: "POST",
      path: "/accounts/wallet/mode",
      access: "session",
      handler: async ({ session, body }) => {
        const b = closed(body, ["id", "advanced"]);
        if (typeof b["advanced"] !== "boolean") throw new CardafinError("INVALID_REQUEST", "advanced must be true or false", { field: "advanced" });
        unwrap(await accounts().setAdvanced(session!, text(b, "id")!, b["advanced"]));
        return done;
      },
    },
    {
      method: "POST",
      path: "/accounts/settings",
      access: "session",
      handler: async ({ session, body }) => {
        const b = closed(body, ["rewardAddress", "track"]);
        const track = b["track"];
        const shape = `track must be { ${TRACK_CHAINS.join(", ")} }, each 0–${TRACK_MAX}`;
        if (typeof track !== "object" || track === null) throw new CardafinError("INVALID_REQUEST", shape, { field: "track" });
        const t = closed(track, [...TRACK_CHAINS]);
        for (const k of TRACK_CHAINS) if (t[k] === undefined) throw new CardafinError("INVALID_REQUEST", shape, { field: k });
        unwrap(
          await accounts().setTrack(session!, stakeAddress(b), {
            external: t["external"] as number,
            internal: t["internal"] as number,
            enterprise: t["enterprise"] as number,
            enterpriseInternal: t["enterpriseInternal"] as number,
          }),
        );
        return done;
      },
    },
    // --- payments ------------------------------------------------------------------------------
    {
      method: "GET",
      path: "/accounts/payees",
      access: "session",
      handler: async ({ session, query }) => ({ status: 200, body: await payments().search(session!, (query.get("q") ?? "").slice(0, 120)) }),
    },
    {
      method: "GET",
      path: "/accounts/receiving",
      access: "session",
      handler: async ({ session }) => ({ status: 200, body: await payments().settings(session!) }),
    },
    {
      method: "POST",
      path: "/accounts/receiving",
      access: "session",
      handler: async ({ session, body }) => {
        const b = closed(body, ["mode", "inboxRewardAddress", "findByUsername", "findByEmail", "whoCanPay", "payFromRewardAddress", "receiveRewardAddress", "receiveAddress"]);
        for (const k of ["findByUsername", "findByEmail"]) {
          if (b[k] !== undefined && typeof b[k] !== "boolean") throw new CardafinError("INVALID_REQUEST", `${k} must be true or false`, { field: k });
        }
        for (const k of ["mode", "whoCanPay", "inboxRewardAddress", "payFromRewardAddress", "receiveRewardAddress", "receiveAddress"]) {
          if (b[k] !== undefined && b[k] !== null && typeof b[k] !== "string") throw new CardafinError("INVALID_REQUEST", `${k} must be a string`, { field: k });
        }
        return { status: 200, body: unwrap(await payments().saveSettings(session!, b as Record<string, never>)) };
      },
    },
    {
      method: "POST",
      path: "/accounts/receiving/address",
      access: "session",
      handler: async ({ session, body }) => {
        const b = closed(body ?? {}, ["rewardAddress", "walletAddress"]);
        const rewardAddress = text(b, "rewardAddress", false);
        const walletAddress = text(b, "walletAddress", false);
        return {
          status: 200,
          body: unwrap(await payments().receiveAddress(session!, { ...(rewardAddress ? { rewardAddress } : {}), ...(walletAddress ? { walletAddress } : {}) })),
        };
      },
    },
    {
      method: "POST",
      path: "/accounts/send/quote",
      access: "session",
      handler: async ({ session, body }) => {
        const b = closed(body, ["to", "amounts", "payFrom", "note", "changeAddress", "coins"]);
        const coins = b["coins"];
        if (coins !== undefined && (!Array.isArray(coins) || coins.length > 200 || !coins.every((c) => typeof c === "string" && /^[0-9a-f]{64}#[0-9]{1,5}$/.test(c)))) {
          throw new CardafinError("INVALID_REQUEST", 'coins is a list of "<tx hash>#<index>"', { field: "coins" });
        }
        const changeAddress = text(b, "changeAddress", false);
        if (typeof b["amounts"] !== "object" || b["amounts"] === null || Array.isArray(b["amounts"])) {
          throw new CardafinError("INVALID_REQUEST", 'amounts is { "lovelace": "50000000", "<unit>": "…" }', { field: "amounts" });
        }
        const payFrom = text(b, "payFrom", false);
        const note = text(b, "note", false);
        return {
          status: 200,
          body: unwrap(
            await payments().quote(session!, {
              to: recipient(b["to"]),
              amounts: b["amounts"] as Record<string, unknown>,
              ...(payFrom !== undefined ? { payFrom } : {}),
              ...(note !== undefined ? { note } : {}),
              ...(changeAddress !== undefined ? { changeAddress } : {}),
              ...(coins !== undefined ? { coins: coins as string[] } : {}),
            }),
          ),
        };
      },
    },
    {
      method: "POST",
      path: "/accounts/send/submit",
      access: "session",
      handler: async ({ session, body }) => {
        const b = closed(body, ["id", "witnessSetHex"]);
        return { status: 200, body: unwrap(await payments().submit(session!, { id: text(b, "id")!, witnessSetHex: text(b, "witnessSetHex")! })) };
      },
    },
    {
      method: "POST",
      path: "/accounts/send/cancel",
      access: "session",
      handler: async ({ session, body }) => {
        unwrap(await payments().cancel(session!, text(closed(body, ["id"]), "id")!));
        return done;
      },
    },
    {
      method: "POST",
      path: "/accounts/pay-address",
      access: "session",
      handler: async ({ session, body }) => {
        const b = closed(body, ["to"]);
        const to = text(b, "to")!;
        if (to.length > 254) throw new CardafinError("INVALID_REQUEST", "to is @username or an email address", { field: "to" });
        return { status: 200, body: unwrap(await payments().payAddress(session!, to)) };
      },
    },
    {
      method: "GET",
      path: "/accounts/notifications",
      access: "session",
      handler: async ({ session, query }) => {
        const raw = query.get("since");
        if (raw !== null && !/^[0-9]{1,16}$/.test(raw)) throw new CardafinError("INVALID_REQUEST", "since is a cursor from an earlier answer (milliseconds)", { field: "since" });
        return { status: 200, body: await payments().notifications(session!, raw === null ? 0 : Number(raw)) };
      },
    },
    {
      method: "GET",
      path: "/accounts/coins",
      access: "session",
      handler: async ({ session, query }) => {
        const change = query.get("changeAddress");
        return { status: 200, body: unwrap(await payments().coins(session!, query.get("rewardAddress") ?? "", change ?? undefined)) };
      },
    },
    {
      method: "GET",
      path: "/accounts/activity",
      access: "session",
      handler: async ({ session }) => ({ status: 200, body: await payments().activity(session!) }),
    },
    {
      method: "POST",
      path: "/accounts/move",
      access: "session",
      handler: async ({ session, body }) => {
        const b = closed(body, ["fromAccount", "toAccount"]);
        return { status: 200, body: unwrap(await payments().move(session!, { from: text(b, "fromAccount")!, to: text(b, "toAccount")! })) };
      },
    },
    {
      method: "GET",
      path: "/accounts/pools",
      access: "public",
      handler: async () => ({ status: 200, body: await accounts().pools() }),
    },
    {
      method: "POST",
      path: "/accounts/delegation",
      access: "session",
      handler: async ({ session, body }) => {
        const b = closed(body, ["rewardAddress", "poolId", "nonce", "domain", "signature"]);
        const poolId = b["poolId"];
        if (poolId !== null && (typeof poolId !== "string" || !/^pool1[0-9a-z]{50,60}$/.test(poolId))) {
          throw new CardafinError("INVALID_REQUEST", "poolId must be a pool1… id, or null to stop delegating", { field: "poolId" });
        }
        const nonce = text(b, "nonce")!;
        return {
          status: 200,
          body: unwrap(
            await accounts().delegate(session!, {
              rewardAddress: stakeAddress(b),
              poolId: poolId as string | null,
              proof: { nonce, domain: text(b, "domain")!, signature: signature(b["signature"]) },
            }),
          ),
        };
      },
    },
  ];
}
