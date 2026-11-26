// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// `npm run console` — the whole service over the in-memory adapters, plus a
// page to watch it work.
//
// It needs no node_modules, no network and no key: `createMemoryApp` imports
// only node builtins and relative files, and the page is three static files.
// So it runs offline from a clean clone, which is what makes "open the
// accounts panel and see 120 rows" a check a stranger can perform.
//
// This is not `src/http/server.ts`. That one wires the real adapters and can
// move real funds. There is no executor behind this one but a fake ledger.

import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

import { createMemoryApp } from "../adapters/memory/app.ts";
import { CAPABILITIES } from "../capabilities/registry.ts";
import type { CapabilityModule } from "../capabilities/types.ts";
import type { PolicyInfo } from "../core/plan.ts";
import type { Network } from "../core/network.ts";
import { parseNetwork } from "../core/network.ts";
import type { LogSink } from "../services/logger.ts";
import { createLogger } from "../services/logger.ts";
import { systemClock } from "../services/clock.ts";
import type { DraftsOptions } from "./drafts.ts";
import { handleDraftsApi } from "./drafts.ts";
import { createHttpHandler } from "./router.ts";
import { createUserServices } from "./services.ts";
import { TestInbox } from "../adapters/memory/inbox.ts";
import { SqliteDatabase } from "../adapters/sqlite/database.ts";
import type { SqlDatabase } from "../ports/database.ts";
import type { ChainPorts } from "../capabilities/types.ts";
import { labelTestWallets, SCENARIO_VERSION, seededTestnet } from "../adapters/testnet/scenario.ts";
import { Testnet } from "../adapters/testnet/testnet.ts";
import { extensionOrigin, handleTestnetApi } from "./testnet-api.ts";
import { FAKE_GOOGLE_PATH, FakeGoogle } from "../adapters/google/fake.ts";
import { createGoogleRoutes } from "./oauth-routes.ts";
import { PERSON_PATH } from "./site.ts";

/**
 * Not a secret and could not be one: the console is a local development
 * surface over imaginary money. It is spelled obviously-fake so that no
 * automatic credential scanner — and no reader — mistakes it for a key.
 */
const DEV_API_KEY = "dev-console-not-a-real-key";

const WEB_DIR = "web";

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
};

/**
 * Resolve a URL path inside `web/`, or undefined if it escapes. Traversal is
 * rejected rather than clamped — a request for `../../.env` is a bug or an
 * attack, and either way the answer is 404, not a file.
 */
export function resolveStatic(urlPath: string, root = WEB_DIR): string | undefined {
  const decoded = decodeURIComponent(urlPath);
  const name =
    PERSON_PATH.test(decoded)
        ? "/person.html"
      : decoded === "/drafts" || decoded.endsWith("/")
        ? `${decoded.replace(/\/?$/, "/")}index.html`
        : decoded;
  const resolved = path.resolve(root, `.${name}`);
  const rootResolved = path.resolve(root);
  if (resolved !== rootResolved && !resolved.startsWith(rootResolved + path.sep)) {
    return undefined;
  }
  return resolved;
}

async function serveStatic(res: ServerResponse, file: string): Promise<boolean> {
  try {
    const body = await readFile(file);
    res.writeHead(200, {
      "content-type": CONTENT_TYPES[path.extname(file)] ?? "application/octet-stream",
      "cache-control": "no-store",
    });
    res.end(body);
    return true;
  } catch {
    return false;
  }
}

export type CapabilityStatus = {
  name: string;
  description: string;
  /** "scaffold" while any route still answers 501. A light, not a gate. */
  state: "scaffold" | "implemented";
  doneWhen: string[];
  routes: { method: "GET" | "POST"; path: string }[];
};

/** Per-module status for the console: the registered routes, read back from
 *  the capability itself, plus its README's description and Done-when. */
export async function describeCapabilities(
  capabilities: readonly CapabilityModule[] = CAPABILITIES,
  root = "src/capabilities",
): Promise<CapabilityStatus[]> {
  const ctx = {
    network: "Preview" as Network,
    log: createLogger({ secrets: [], sink: () => {} }),
    clock: systemClock,
  };

  const out: CapabilityStatus[] = [];
  for (const capability of [...capabilities].sort((a, b) => a.name.localeCompare(b.name))) {
    const dir = path.join(root, capability.name);
    const readme = await readFile(path.join(dir, "README.md"), "utf8").catch(() => "");
    const declaration = await readFile(path.join(dir, "capability.ts"), "utf8").catch(() => "");
    // The registered one-line summary: a README's second line is often half a wrapped sentence.
    const description = capability.summary;
    const doneWhen = [...readme.matchAll(/^(node |npm run )[^\n]*$/gm)].map((m) => m[0] ?? "");
    out.push({
      name: capability.name,
      description,
      state: declaration.includes("notBuilt") ? "scaffold" : "implemented",
      doneWhen,
      routes: capability.routes(ctx).map((r) => ({ method: r.method, path: `/v1${r.path}` })),
    });
  }
  return out;
}

export type DevHandlerOptions = {
  /** The database for profiles and sign-in. Default: a fresh in-memory SQLite. */
  db?: SqlDatabase;
  /** Where sign-in emails go. Default: a fresh test inbox. */
  inbox?: TestInbox;
  /** The test network wallet management reads. Default: the seeded scenario. */
  testnet?: Testnet;
  /**
   * Where the test network is saved after every change and restored from on
   * start, so payments made in the app survive a restart. Default: not saved.
   */
  testnetFile?: string;
  /** Where /drafts reads pages and saves answers. Tests point these at a temp folder. */
  drafts?: DraftsOptions;
  /** Where the request log goes. The console leaves it on stderr; the probe
   *  silences it, since its own report is the output. */
  logSink?: LogSink;
  /** The stand-in for Google. Default: a fresh one, its consent page at /dev/google. */
  google?: FakeGoogle;
};

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** The fake Google's consent screen: type an email, press Continue. No script, so no CSP trouble. */
function fakeGooglePage(q: URLSearchParams): string {
  const hidden = ["state", "redirect_uri", "code_challenge"]
    .map((name) => `<input type="hidden" name="${name}" value="${escapeHtml(q.get(name) ?? "")}">`)
    .join("");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Google (dev) · cardafin</title><link rel="icon" href="/mark.svg" type="image/svg+xml"><link rel="stylesheet" href="/site.css">
<style>
  body { min-height: 100vh; display: grid; place-items: start center; padding: 64px 16px; }
  .card { width: min(100%, 420px); display: grid; gap: 16px; }
  .card h1 { font-size: 22px; font-weight: 600; }
</style></head>
<body><form class="card" method="post" action="${FAKE_GOOGLE_PATH}">
  <span class="tag amber" style="justify-self:start">Dev only · fake Google</span>
  <h1>Sign in with Google</h1>
  <p class="muted" style="font-size:14px">Nothing leaves this computer. The email you type is the Google account cardafin sees, already verified.</p>
  <div class="field"><label for="email">Email</label><input class="input" id="email" name="email" type="email" autocomplete="email" placeholder="you@example.com" required autofocus></div>
  ${hidden}
  <button class="btn btn-primary btn-lg btn-block" type="submit" name="action" value="continue">Continue</button>
  <button class="btn btn-ghost btn-block" type="submit" name="action" value="cancel" formnovalidate>Cancel</button>
</form></body></html>`;
}

async function readForm(req: IncomingMessage): Promise<URLSearchParams> {
  let body = "";
  for await (const chunk of req) {
    body += String(chunk);
    if (body.length > 16_384) break;
  }
  return new URLSearchParams(body);
}

export function createDevHandler(network: Network, opts: DevHandlerOptions = {}) {
  const app = createMemoryApp(network, opts.logSink ? { logSink: opts.logSink } : {});
  const policies = new Map<string, PolicyInfo>();
  const inbox = opts.inbox ?? new TestInbox();
  const restored = opts.testnet ? undefined : opts.testnetFile ? loadTestnet(opts.testnetFile) : undefined;
  let testnet = opts.testnet ?? restored ?? seededTestnet();
  let savedAt = restored ? testnet.changes : -1;
  const save = (): void => {
    if (!opts.testnetFile || testnet.changes === savedAt) return;
    const tmp = `${opts.testnetFile}.tmp`;
    writeFileSync(tmp, JSON.stringify({ scenario: SCENARIO_VERSION, chain: testnet.snapshot() }));
    renameSync(tmp, opts.testnetFile);
    savedAt = testnet.changes;
  };
  // The harness can reset the network; modules hold this proxy, not the instance.
  const chain: ChainPorts = {
    accounts: { getAccountAddresses: (a) => testnet.getAccountAddresses(a), getUtxosBatch: (a) => testnet.getUtxosBatch(a), isUsed: (a) => testnet.isUsed(a), get network() { return testnet.network; } },
    stake: { getStakeAccount: (a) => testnet.getStakeAccount(a), listPools: () => testnet.listPools(), currentEpoch: () => testnet.currentEpoch(), get network() { return testnet.network; } },
    assets: { describe: (u) => testnet.describe(u) },
    delegator: { delegate: (a, p) => testnet.delegate(a, p) },
    submitter: { submitTx: (tx) => testnet.submitTx(tx), currentSlot: () => testnet.currentSlot() },
    explorer: {
      chainSummary: () => testnet.chainSummary(),
      latestTxs: (l, o) => testnet.latestTxs(l, o),
      txDetail: (h) => testnet.txDetail(h),
      addressDetail: (a, l) => testnet.addressDetail(a, l),
      stakeDetail: (a, l) => testnet.stakeDetail(a, l),
      assetDetail: (u, l) => testnet.assetDetail(u, l),
      assetList: () => testnet.assetList(),
      poolList: () => testnet.poolList(),
      search: (q) => testnet.search(q),
    },
  };
  const db = opts.db ?? new SqliteDatabase(":memory:");
  const fakeGoogle = opts.google ?? new FakeGoogle();
  const callbackPath = "/v1/sessions/google/callback";
  // Migrations are async, so the API is ready a moment after the handler exists.
  const ready = (async () => {
    const { services } = await createUserServices({
      db,
      mailer: inbox,
      capabilities: CAPABILITIES,
      chain,
      network,
    });
    const google = createGoogleRoutes({
      services,
      provider: fakeGoogle,
      // The console answers on whatever host it was opened as.
      redirectUri: (req) => `http://${req.headers.host ?? "localhost"}${callbackPath}`,
      network,
      log: app.log,
      clock: systemClock,
      secureCookies: false,
    });
    const handler = createHttpHandler({
      wallet: app.wallet,
      tx: app.tx,
      config: { network, apiKeys: [DEV_API_KEY] },
      log: app.log,
      policies,
      capabilities: CAPABILITIES,
      clock: systemClock,
      services,
      // Served over plain http://localhost, where a Secure cookie would never be sent.
      secureCookies: false,
    });
    return { handler, google };
  })();
  const api = ready.then((r) => r.handler);

  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const urlPath = (req.url ?? "/").split("?")[0] ?? "/";

    if (await (await ready).google(req, res)) {
      return;
    }

    // The fake Google's consent screen (dev only): type an email, Continue.
    if (urlPath === FAKE_GOOGLE_PATH) {
      if (req.method === "POST") {
        const form = await readForm(req);
        const redirectUri = form.get("redirect_uri") ?? "";
        // Only ever back to this console's own callback: no open redirect, even in dev.
        let target: URL | undefined;
        try {
          target = new URL(redirectUri);
        } catch {
          target = undefined;
        }
        if (!target || target.host !== req.headers.host || target.pathname !== callbackPath) {
          res.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
          res.end("bad redirect_uri");
          return;
        }
        const state = form.get("state") ?? "";
        const location =
          form.get("action") === "cancel" || !form.get("email")
            ? `${callbackPath}?error=access_denied&state=${encodeURIComponent(state)}`
            : fakeGoogle.consent({ email: form.get("email") ?? "", state, redirectUri, codeChallenge: form.get("code_challenge") ?? "" });
        res.writeHead(302, { location, "cache-control": "no-store" });
        res.end();
        return;
      }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      res.end(fakeGooglePage(new URL(req.url ?? "/", "http://localhost").searchParams));
      return;
    }

    // The wallet extension's dev provider reads the explorer (pools, asset names) from its own origin.
    const walletOrigin = extensionOrigin(req);
    if (walletOrigin && req.method === "GET" && urlPath.startsWith("/v1/explorer/")) {
      res.setHeader("access-control-allow-origin", walletOrigin);
      res.setHeader("vary", "origin");
    }

    if (urlPath.startsWith("/v1/")) {
      // The console is same-origin and unauthenticated by design; the API
      // key exists only so the router's fail-closed gate stays exercised
      // exactly as it is in production rather than being bypassed here.
      req.headers.authorization ??= `Bearer ${DEV_API_KEY}`;
      await (await api)(req, res);
      save();
      return;
    }

    // The test inbox: every email the dev server "sent", newest first.
    if (urlPath === "/dev/inbox") {
      if (req.method === "POST") {
        inbox.clear();
      }
      res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify({ messages: inbox.list() }));
      return;
    }

    if (await handleDraftsApi(req, res, urlPath, opts.drafts)) {
      return;
    }

    if (urlPath.startsWith("/testnet/api/")) {
      // The users list reads the profile tables, which exist once migrations have run.
      await api;
      await handleTestnetApi(req, res, urlPath, {
        db,
        get: () => testnet,
        reset: () => {
          testnet = seededTestnet();
          savedAt = -1;
          return testnet;
        },
      });
      save();
      return;
    }

    // Only the dev server answers this: the header's Dev menu appears where it does.
    if (urlPath === "/dev/config") {
      res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ network, apiKey: DEV_API_KEY }));
      return;
    }

    const file = resolveStatic(urlPath);
    if (file !== undefined && (await serveStatic(res, file))) {
      return;
    }
    // Pages without their extension: /signin → signin.html.
    if (file !== undefined && path.extname(file) === "" && (await serveStatic(res, `${file}.html`))) {
      return;
    }

    res.writeHead(404, { "content-type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: { code: "NOT_FOUND", message: urlPath } }));
  };
}

function main(): void {
  const requested = process.env["CARDAFIN_NETWORK"] ?? "Preview";
  const parsed = parseNetwork(requested);
  if (!parsed.ok) {
    process.stderr.write(`error: ${parsed.error.code} ${parsed.error.message}\n`);
    process.exitCode = 2;
    return;
  }

  const port = Number(process.env["CARDAFIN_HTTP_PORT"] ?? 8787);
  const server = createServer((req, res) => {
    void createDevHandlerSingleton(parsed.value)(req, res);
  });

  server.listen(port, () => {
    process.stdout.write(
      `cardafin on http://localhost:${port}/  (${parsed.value}, memory adapters, no real funds)\n` +
        `  tools    http://localhost:${port}/testnet   (the Dev menu in the header has the rest)\n` +
        `  inbox    http://localhost:${port}/inbox     (sign-in emails land here, nothing is really sent)\n` +
        `  database ${devDatabasePath()}\n` +
        `wallet login needs a CIP-30 wallet in the browser: install test-wallet/ once with \`npm run wallet:install\` (test-wallet/README.md)\n`,
    );
  });

  const shutdown = (): void => {
    server.close(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

/** The saved test network, if there is one from this scenario; else undefined (and it is seeded afresh). */
function loadTestnet(file: string): Testnet | undefined {
  if (!existsSync(file)) return undefined;
  try {
    const saved = JSON.parse(readFileSync(file, "utf8")) as { scenario?: string; chain?: unknown };
    if (saved.scenario !== SCENARIO_VERSION) return undefined;
    const net = Testnet.restore(saved.chain);
    if (net) labelTestWallets(net);
    return net ?? undefined;
  } catch {
    return undefined;
  }
}

/**
 * The console keeps profiles in a SQLite file under .data/ (git-ignored), so
 * what you set up survives a restart. CARDAFIN_DEV_DB=:memory: starts clean
 * every time; any other value is a file path.
 */
function devDatabasePath(): string {
  return process.env["CARDAFIN_DEV_DB"] ?? path.join(".data", "dev.sqlite");
}

let handler: ReturnType<typeof createDevHandler> | undefined;
function createDevHandlerSingleton(network: Network): ReturnType<typeof createDevHandler> {
  if (!handler) {
    const file = devDatabasePath();
    if (file !== ":memory:") {
      mkdirSync(path.dirname(file), { recursive: true });
    }
    handler = createDevHandler(network, { db: new SqliteDatabase(file), ...(file !== ":memory:" ? { testnetFile: path.join(path.dirname(file), "testnet.json") } : {}) });
  }
  return handler;
}

if (process.argv[1] !== undefined && import.meta.url.endsWith(path.basename(process.argv[1]))) {
  main();
}
