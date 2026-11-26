#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Install test-wallet/ into a Chrome profile for good — the same as
// chrome://extensions → Developer mode → Load unpacked, without the clicks.
//
//   npm run wallet:install -- --chrome /path/to/chrome --profile /path/to/user-data-dir
//   (or set CHROME and CHROME_PROFILE)
//
// Why not `--load-extension`: an extension loaded that way lasts only as long
// as that one Chrome process. Restart Chrome, or open it from a launcher that
// does not pass the flag, and the wallet is gone. This uses Chrome's own
// DevTools command, Extensions.loadUnpacked, which registers the folder as an
// unpacked extension in the profile, where it stays across restarts and
// picks up edits to the folder on the next restart (or Reload in
// chrome://extensions).
//
// It also switches on Developer mode for the profile (the toggle at the top
// of chrome://extensions): newer Chrome keeps unpacked extensions disabled
// ("unsupportedDeveloperExtension") while it is off.
//
// Chrome must not be running on that profile: the profile is locked while it
// is. Needs Chrome or Chromium 126+; nothing from npm.

import { spawn } from "node:child_process";
import { existsSync, lstatSync, readFileSync, readlinkSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const EXTENSION = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "test-wallet");
const TIMEOUT_MS = 30_000;

function option(name, envName) {
  const index = process.argv.indexOf(`--${name}`);
  const value = index >= 0 ? process.argv[index + 1] : process.env[envName];
  return value && value.trim() !== "" ? value : undefined;
}

function fail(message) {
  process.stderr.write(`wallet:install: ${message}\n`);
  process.exit(1);
}

/**
 * Chrome's profile lock is a symlink to "<hostname>-<pid>". A Chrome that
 * was killed can leave it behind, so a lock whose process is gone does not
 * count.
 */
function isLocked(profile) {
  let target;
  try {
    lstatSync(path.join(profile, "SingletonLock"));
    target = readlinkSync(path.join(profile, "SingletonLock"));
  } catch {
    return false;
  }
  const dash = target.lastIndexOf("-");
  const host = target.slice(0, dash);
  const pid = Number(target.slice(dash + 1));
  if (host !== hostname() || !Number.isInteger(pid)) {
    return true; // another machine's Chrome, or a shape we do not know: be careful
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

/** Talk to Chrome over --remote-debugging-pipe: JSON messages, NUL-separated, on fds 3 and 4. */
export function installExtension({ chrome, profile, extension = EXTENSION, timeoutMs = TIMEOUT_MS }) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      chrome,
      [
        "--remote-debugging-pipe",
        "--enable-unsafe-extension-debugging",
        "--headless=new",
        "--no-first-run",
        "--no-default-browser-check",
        "--no-sandbox",
        "--disable-gpu",
        `--user-data-dir=${profile}`,
        "about:blank",
      ],
      { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] },
    );
    const toChrome = child.stdio[3];
    const fromChrome = child.stdio[4];
    let buffer = "";
    let outcome;
    const timer = setTimeout(() => {
      outcome ??= { error: new Error(`Chrome did not answer within ${timeoutMs / 1000}s`) };
      child.kill();
    }, timeoutMs);

    fromChrome.on("data", (chunk) => {
      buffer += chunk.toString();
      let end;
      while ((end = buffer.indexOf("\0")) >= 0) {
        const message = JSON.parse(buffer.slice(0, end));
        buffer = buffer.slice(end + 1);
        if (message.id !== 1) continue;
        outcome = message.error
          ? { error: new Error(`Chrome refused: ${message.error.message}`) }
          : { id: message.result.id };
        // Close cleanly, so the profile is written to disk before we report.
        toChrome.write(`${JSON.stringify({ id: 2, method: "Browser.close" })}\0`);
      }
    });
    child.on("error", (error) => {
      outcome ??= { error };
    });
    child.on("exit", () => {
      clearTimeout(timer);
      if (outcome?.id) resolve(outcome.id);
      else reject(outcome?.error ?? new Error("Chrome exited before answering"));
    });
    toChrome.write(`${JSON.stringify({ id: 1, method: "Extensions.loadUnpacked", params: { path: extension } })}\0`);
  });
}

/**
 * Developer mode on, in the profile's (unprotected) Preferences file, once
 * Chrome has closed and written it. `Default` is the profile Chrome uses
 * unless told otherwise.
 */
export function enableDeveloperMode(profile) {
  const file = path.join(profile, "Default", "Preferences");
  const prefs = JSON.parse(readFileSync(file, "utf8"));
  prefs.extensions ??= {};
  prefs.extensions.ui ??= {};
  prefs.extensions.ui.developer_mode = true;
  writeFileSync(file, JSON.stringify(prefs));
}

async function main() {
  const chrome = option("chrome", "CHROME");
  const profile = option("profile", "CHROME_PROFILE");
  if (!chrome || !profile) {
    fail(
      "say which Chrome and which profile:\n" +
        "  npm run wallet:install -- --chrome /path/to/chrome --profile /path/to/user-data-dir\n" +
        "The profile is the folder Chrome's --user-data-dir points at (chrome://version shows it as \"Profile Path\", less the last folder).",
    );
  }
  if (!existsSync(chrome)) fail(`no Chrome at ${chrome}`);
  if (isLocked(profile)) fail(`Chrome is running on ${profile}. Close it, then run this again.`);

  try {
    const id = await installExtension({ chrome, profile: path.resolve(profile) });
    enableDeveloperMode(path.resolve(profile));
    process.stdout.write(
      `Cardafin Web Wallet installed (extension id ${id}) in ${profile}, with Developer mode on.\n` +
        "It stays installed across restarts. Start Chrome as usual and open http://localhost:8787/.\n",
    );
  } catch (error) {
    fail(
      `${error.message}\nIf this Chrome is older than 126, install by hand instead: ` +
        "chrome://extensions → Developer mode → Load unpacked → choose test-wallet/.",
    );
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
