// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The HTTP entry point: `npm run serve`. Wires the real adapters through
// `createApp`, builds the routing handler, and listens. See
// docs/ARCHITECTURE.md §9.
//
// Mirrors `cli.ts`'s two rules for a misconfigured environment: a bad
// `Config` is reported before any adapter is constructed, and the process
// exits 2 (not 1) so a deploy script can tell "cardafin refused to start"
// apart from "a request failed".

import { createServer } from "node:http";
import process from "node:process";

import { createApp } from "../app.ts";
import { CAPABILITIES } from "../capabilities/registry.ts";
import type { Config } from "../config.ts";
import { loadConfig } from "../config.ts";
import { isMainnet } from "../core/network.ts";
import type { PolicyInfo } from "../core/plan.ts";
import { PostgresDatabase } from "../adapters/postgres/database.ts";
import { SmtpMailer } from "../adapters/smtp/mailer.ts";
import { GoogleOAuthProvider } from "../adapters/google/google.ts";
import { systemClock } from "../services/clock.ts";
import { createGoogleRoutes } from "./oauth-routes.ts";
import { createHttpHandler } from "./router.ts";
import type { UserServices } from "./services.ts";
import { createUserServices } from "./services.ts";
import { createSiteHandler } from "./site.ts";

const EXIT_MISCONFIGURED = 2;

function mainnetBanner(config: Config): void {
  const line = "!".repeat(70);
  process.stderr.write(
    `\n${line}\nMAINNET: ${config.network} — this HTTP surface can move REAL FUNDS.\n${line}\n\n`,
  );
}

async function main(): Promise<void> {
  const loaded = loadConfig(process.env);
  if (!loaded.ok) {
    process.stderr.write(`error: ${loaded.error.code} ${loaded.error.message}\n`);
    process.exitCode = EXIT_MISCONFIGURED;
    return;
  }
  const config = loaded.value;

  if (isMainnet(config.network)) {
    mainnetBanner(config);
  }

  const app = createApp(config);
  const policies = new Map<string, PolicyInfo>();

  // Profiles and sign-in: Postgres + SMTP, when configured. Migrations run
  // here, before the first request.
  let services: UserServices | undefined;
  if (config.profiles) {
    const db = new PostgresDatabase(config.profiles.databaseUrl);
    const mailer = new SmtpMailer({ url: config.profiles.smtpUrl, from: config.profiles.mailFrom });
    const created = await createUserServices({ db, mailer, capabilities: CAPABILITIES });
    services = created.services;
    app.log.info("profiles and sign-in are on", { migrationsApplied: created.applied.length });
  } else {
    app.log.warn("profiles and sign-in are off: set DATABASE_URL, SMTP_URL and MAIL_FROM to turn them on");
  }

  const api = createHttpHandler({
    wallet: app.wallet,
    tx: app.tx,
    config,
    log: app.log,
    policies,
    capabilities: CAPABILITIES,
    ...(services ? { services } : {}),
    secureCookies: config.secureCookies,
  });
  const site = createSiteHandler();
  // "Continue with Google", when GOOGLE_CLIENT_ID/SECRET/REDIRECT_URL are set.
  const google = createGoogleRoutes({
    ...(services ? { services } : {}),
    ...(config.google ? { provider: new GoogleOAuthProvider({ clientId: config.google.clientId, clientSecret: config.google.clientSecret }) } : {}),
    redirectUri: config.google?.redirectUrl ?? "",
    network: config.network,
    log: app.log,
    clock: systemClock,
    secureCookies: config.secureCookies,
  });
  if (config.google && !services) {
    app.log.warn("Google sign-in is configured but profiles are off: it needs DATABASE_URL, SMTP_URL and MAIL_FROM too");
  }

  // One origin for the website and the API, so the session cookie works.
  const server = createServer((req, res) => {
    void (async () => {
      const path = (req.url ?? "/").split("?")[0] ?? "/";
      if (await google(req, res)) return;
      if (path.startsWith("/v1/") || !(await site(req, res))) {
        await api(req, res);
      }
    })();
  });

  server.listen(config.httpPort, () => {
    app.log.info("listening", { port: config.httpPort, network: config.network });
  });

  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    app.log.info("shutting down", { signal });
    server.close(() => {
      process.exit(0);
    });
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

await main();
