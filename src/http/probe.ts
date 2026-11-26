// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// `npm run console:probe` — the dev server's checks without a browser.
//
// `npm run console` is the nicer way to watch a module work, but it assumes
// you can open localhost in a browser, and in a sandbox you may not be able
// to. So the same surface is exercised here and printed as text: every page,
// every dev endpoint, and every route each capability registered.
//
// Exit 0 means everything answered as expected. A 501 is expected — an
// unwritten route is supposed to say so.

import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import process from "node:process";
import path from "node:path";

import type { Network } from "../core/network.ts";
import { parseNetwork } from "../core/network.ts";
import { createTestSigner } from "../capabilities/identity/testkit.ts";
import { TestInbox } from "../adapters/memory/inbox.ts";
import { createDevHandler, describeCapabilities } from "./dev-server.ts";

export type Check = {
  method: "GET" | "POST";
  path: string;
  /** Statuses that mean "working as intended". */
  expect: number[];
  status: number;
  note: string;
  ok: boolean;
};

export type ProbeReport = {
  network: Network;
  checks: Check[];
  failures: Check[];
  /** One line per capability: how many of its routes are live vs still 501. */
  modules: { name: string; state: string; live: number; todo: number }[];
};

async function send(
  baseUrl: string,
  method: "GET" | "POST",
  urlPath: string,
  expect: number[],
  note = "",
  body: unknown = {},
  cookie?: string,
): Promise<{ check: Check; body: unknown; setCookie?: string }> {
  let status = 0;
  let detail = note;
  let answer: unknown;
  let setCookie: string | undefined;
  try {
    const res = await fetch(`${baseUrl}${urlPath}`, {
      method,
      headers: {
        ...(method === "POST" ? { "content-type": "application/json" } : {}),
        ...(cookie ? { cookie } : {}),
      },
      ...(method === "POST" ? { body: JSON.stringify(body) } : {}),
    });
    setCookie = res.headers.get("set-cookie") ?? undefined;
    status = res.status;
    const type = res.headers.get("content-type") ?? "";
    if (note === "" && type.startsWith("text/html")) {
      detail = "text/html";
    }
    answer = type.startsWith("application/json") ? await res.json() : undefined;
  } catch (e) {
    detail = e instanceof Error ? e.message : String(e);
  }
  return {
    check: { method, path: urlPath, expect, status, note: detail, ok: expect.includes(status) },
    body: answer,
    ...(setCookie ? { setCookie } : {}),
  };
}

async function run(
  baseUrl: string,
  method: "GET" | "POST",
  urlPath: string,
  expect: number[],
  note = "",
): Promise<Check> {
  return (await send(baseUrl, method, urlPath, expect, note)).check;
}

/**
 * Wallet login, for real: a challenge, signed by a throwaway key made for
 * this run (identity's testkit — node:crypto, never written down), then
 * verified, then replayed. The replay must be refused.
 */
async function loginRoundTrip(baseUrl: string): Promise<Check[]> {
  const domain = "probe.localhost";
  const challenge = await send(baseUrl, "POST", "/v1/identity/challenge", [200], "login: challenge issued", { domain });
  const issued = challenge.body as { nonce?: string; message?: string; network?: string } | undefined;
  if (!challenge.check.ok || typeof issued?.message !== "string") {
    return [challenge.check];
  }
  const signer = createTestSigner();
  const signature = signer.signData(new TextEncoder().encode(issued.message), issued.network === "Mainnet" ? 1 : 0);
  const body = { nonce: issued.nonce, domain, signature };
  const verified = await send(baseUrl, "POST", "/v1/identity/verify", [200], "login: signed with a throwaway key, verified", body);
  const replay = await send(baseUrl, "POST", "/v1/identity/verify", [401], "login: the same signature again is refused", body);
  return [challenge.check, verified.check, replay.check];
}

/**
 * Email sign-up, for real: a code to the test inbox, read back, verified
 * (which sets the session cookie), a username claimed, the profile read,
 * signed out — and the old cookie refused afterwards.
 */
async function emailRoundTrip(baseUrl: string, inbox: TestInbox): Promise<Check[]> {
  const email = `probe-${Date.now()}@example.com`;
  const checks: Check[] = [];
  const start = await send(baseUrl, "POST", "/v1/sessions/email/start", [200], "email: code sent to the test inbox", { email });
  checks.push(start.check);
  const code = inbox.latestCode(email);
  if (!code) return checks;
  const verified = await send(baseUrl, "POST", "/v1/sessions/email/verify", [200], "email: code verified, profile created", { email, code });
  checks.push(verified.check);
  const cookie = verified.setCookie?.split(";")[0];
  if (!cookie) return checks;
  const username = `probe_${Date.now().toString(36)}`;
  checks.push((await send(baseUrl, "POST", "/v1/profiles/username", [200], "profile: username claimed", { username }, cookie)).check);
  const me = await send(baseUrl, "GET", "/v1/profiles/me", [200], "profile: read back", {}, cookie);
  const gotName = (me.body as { username?: string } | undefined)?.username === username;
  checks.push({ ...me.check, ok: me.check.ok && gotName, note: gotName ? me.check.note : "profile: username missing" });
  checks.push((await send(baseUrl, "POST", "/v1/sessions/signout", [200], "session: signed out", {}, cookie)).check);
  checks.push((await send(baseUrl, "GET", "/v1/profiles/me", [401], "session: the old cookie no longer works", {}, cookie)).check);
  return checks;
}

export async function probe(network: Network): Promise<ProbeReport> {
  // One handler for the whole probe: `createDevHandler` builds a memory app,
  // and building a fresh one per request would hand every check a different
  // fixture ledger.
  const inbox = new TestInbox();
  const handler = createDevHandler(network, { logSink: () => {}, inbox });
  const server = createServer((req, res) => {
    void handler(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const checks: Check[] = [
      await run(baseUrl, "GET", "/v1/health", [200], "no auth needed"),
      await run(baseUrl, "GET", "/", [200], "landing page"),
      await run(baseUrl, "GET", "/signin", [200], "sign-in page"),
      await run(baseUrl, "GET", "/profile", [200], "profile page"),
      await run(baseUrl, "GET", "/inbox", [200], "test inbox"),
      await run(baseUrl, "GET", "/help", [200], "help: Cardano explained"),
      await run(baseUrl, "GET", "/explorer", [200], "explorer: the chain, public"),
      await run(baseUrl, "GET", "/explorer.mjs", [200]),
      await run(baseUrl, "GET", "/@someone", [200], "a public profile page"),
      await run(baseUrl, "GET", "/build", [200], "how it's built"),
      await run(baseUrl, "GET", "/tokens", [200], "your own tokens"),
      await run(baseUrl, "GET", "/testnet", [200], "the test network's harness"),
      // Every page imports these. A 404 here breaks the pages silently in
      // the browser, so it is worth a line in a report nobody can miss.
      await run(baseUrl, "GET", "/login.mjs", [200], "browser half of wallet login"),
      await run(baseUrl, "GET", "/wallet.mjs", [200], "CIP-30 discovery"),
      await run(baseUrl, "GET", "/dev/config", [200], "dev only: the Dev menu's switch"),
      await run(baseUrl, "GET", "/dev/inbox", [200], "dev only: the test inbox"),
      await run(baseUrl, "GET", "/console", [404], "the old console is gone"),
      await run(baseUrl, "GET", "/drafts", [200], "plans in progress"),
      await run(baseUrl, "GET", "/drafts/api/list", [200]),
      await run(baseUrl, "GET", "/v1/wallet/address", [200], "fixture ledger"),
      await run(baseUrl, "GET", "/v1/wallet/balance", [200], "fixture ledger"),
      // Not a formality: the dev server serves files off disk, so traversal is
      // the one way this process could hand out something it should not.
      await run(baseUrl, "GET", "/../../.env", [404], "traversal refused"),
      await run(baseUrl, "GET", "/v1/nothing-here", [404]),
    ];

    const described = await describeCapabilities();
    const modules: ProbeReport["modules"] = [];

    for (const capability of described) {
      let live = 0;
      let todo = 0;
      for (const route of capability.routes) {
        // 400 is a live route refusing the probe's empty body, which is
        // what a route with required fields should do; 401 is a live route
        // that needs someone signed in, and the probe is not (yet).
        const check = await run(baseUrl, route.method, route.path, [200, 400, 401, 501]);
        checks.push(check);
        if (check.status === 501) {
          check.note = "not built yet";
          todo += 1;
        } else if (check.ok) {
          check.note =
            check.status === 400 ? "live — refuses an empty body" : check.status === 401 ? "live — needs sign-in" : "live";
          live += 1;
        }
      }
      modules.push({ name: capability.name, state: capability.state, live, todo });
    }

    if (described.some((c) => c.name === "identity" && c.state === "implemented")) {
      checks.push(...(await loginRoundTrip(baseUrl)));
    }
    if (described.some((c) => c.name === "sessions" && c.state === "implemented")) {
      checks.push(...(await emailRoundTrip(baseUrl, inbox)));
    }

    return { network, checks, failures: checks.filter((c) => !c.ok), modules };
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

export function formatReport(report: ProbeReport): string {
  const width = Math.max(...report.checks.map((c) => `${c.method} ${c.path}`.length));
  const rows = report.checks.map((c) => {
    const mark = c.ok ? (c.status === 501 ? "todo" : "ok  ") : "FAIL";
    const label = `${c.method} ${c.path}`.padEnd(width);
    return `  ${mark}  ${String(c.status).padStart(3)}  ${label}  ${c.note}`.trimEnd();
  });

  const moduleRows = report.modules.map(
    (m) => `  ${m.name.padEnd(10)} ${m.state.padEnd(12)} ${m.live} live, ${m.todo} not built`,
  );

  const verdict =
    report.failures.length === 0
      ? `all ${report.checks.length} checks answered as expected`
      : `${report.failures.length} of ${report.checks.length} checks failed`;

  return [
    `cardafin console probe — ${report.network}, memory adapters, no network and no key`,
    "",
    ...rows,
    "",
    "modules:",
    ...moduleRows,
    "",
    verdict,
    "",
  ].join("\n");
}

async function main(): Promise<void> {
  const parsed = parseNetwork(process.env["CARDAFIN_NETWORK"] ?? "Preview");
  if (!parsed.ok) {
    process.stderr.write(`error: ${parsed.error.code} ${parsed.error.message}\n`);
    process.exitCode = 2;
    return;
  }

  const report = await probe(parsed.value);
  process.stdout.write(formatReport(report));
  if (report.failures.length > 0) {
    process.exitCode = 1;
  }
}

if (process.argv[1] !== undefined && import.meta.url.endsWith(path.basename(process.argv[1]))) {
  await main();
}
