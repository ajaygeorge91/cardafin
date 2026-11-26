#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Run a command against a real, throwaway Postgres.
//
//   node scripts/with-postgres.mjs <command> [args…]      (npm run test:postgres uses this)
//
// If DATABASE_URL is already set, that database is used and nothing is
// started. Otherwise: initdb into .data/pg-<random>/ inside the project,
// start Postgres listening on a Unix socket in that folder only (no TCP
// port, no root), run the command with DATABASE_URL pointing at it, then
// stop it and delete the folder — whatever the command's outcome.
//
// Finds the Postgres binaries through PG_BIN, then `pg_config --bindir`,
// then /usr/lib/postgresql/<newest>/bin.

import { execFileSync, spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";
import process from "node:process";

function findBin() {
  const candidates = [];
  if (process.env.PG_BIN) candidates.push(process.env.PG_BIN);
  try {
    candidates.push(execFileSync("pg_config", ["--bindir"], { encoding: "utf8" }).trim());
  } catch {
    // no pg_config on PATH
  }
  if (existsSync("/usr/lib/postgresql")) {
    const versions = readdirSync("/usr/lib/postgresql").filter((v) => /^\d+$/.test(v)).sort((a, b) => Number(b) - Number(a));
    candidates.push(...versions.map((v) => `/usr/lib/postgresql/${v}/bin`));
  }
  const bin = candidates.find((dir) => existsSync(path.join(dir, "initdb")) && existsSync(path.join(dir, "pg_ctl")));
  if (!bin) {
    throw new Error("no Postgres binaries found (initdb, pg_ctl). Install Postgres, or set PG_BIN, or set DATABASE_URL.");
  }
  return bin;
}

function run(command, args, env) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio: "inherit", env });
    child.on("exit", (code, signal) => resolve(code ?? (signal ? 1 : 0)));
  });
}

const [command, ...args] = process.argv.slice(2);
if (!command) {
  process.stderr.write("usage: node scripts/with-postgres.mjs <command> [args…]\n");
  process.exit(2);
}

if (process.env.DATABASE_URL) {
  process.exit(await run(command, args, process.env));
}

const bin = findBin();
const dir = path.resolve(".data", `pg-${randomBytes(4).toString("hex")}`);
const data = path.join(dir, "data");
const port = String(20000 + Math.floor(Math.random() * 20000));
mkdirSync(dir, { recursive: true });

let code = 1;
try {
  spawnSync(path.join(bin, "initdb"), ["-D", data, "-U", "cardafin", "--auth=trust", "--encoding=UTF8", "--no-sync"], { stdio: "ignore" });
  const started = spawnSync(path.join(bin, "pg_ctl"), [
    "-D", data, "-l", path.join(dir, "postgres.log"), "-w", "start",
    "-o", `-p ${port} -k ${dir} -c listen_addresses='' -c fsync=off`,
  ], { stdio: "ignore" });
  if (started.status !== 0) {
    throw new Error(`Postgres did not start; see ${path.join(dir, "postgres.log")}`);
  }
  const url = `postgresql://cardafin@localhost/postgres?host=${encodeURIComponent(dir)}&port=${port}`;
  process.stderr.write(`throwaway Postgres (${path.basename(path.dirname(bin))}) on ${dir}\n`);
  code = await run(command, args, { ...process.env, DATABASE_URL: url });
} catch (error) {
  process.stderr.write(`with-postgres: ${error.message}\n`);
} finally {
  spawnSync(path.join(bin, "pg_ctl"), ["-D", data, "-m", "fast", "-w", "stop"], { stdio: "ignore" });
  rmSync(dir, { recursive: true, force: true });
}
process.exit(code);
