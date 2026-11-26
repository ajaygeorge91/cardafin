# sessions

Sign in by email code, password, Google or wallet signature, with an optional authenticator
app as a second step; one account, many sign-in methods.

Depends on `identity` **only** through `ports/identity.ts` — it has no idea what COSE is, and
its tests run against a fake verifier.

## Status

Built: email sign-in (which is sign-up for a new address), password, Google (OAuth 2.0 code
flow with PKCE), wallet sign-in, an authenticator app (TOTP) with recovery codes, adding and
changing emails, linking and unlinking wallets and Google, the session list (revoke one, sign
out everywhere else), sign out and sign out everywhere.

## Email is the anchor

Every account has at least one verified email: it is how people get back in when a wallet is
lost, and how cardafin reaches them. So:

- signing in with an email that has no account **creates** one;
- signing in with a wallet that is on no account creates **nothing** — the answer is
  `{ signedIn: false, reason: "no-account" }`, and the person signs up with email, then links
  the wallet.

Email codes: 6 digits, 10-minute expiry, 5 attempts, single use, only the newest works, stored
hashed, never logged; at most 5 per address and 20 per client per hour; the same answer
whether or not the address is registered.

## The link rules — each has a test that fails without it

- A credential on **another** account is refused: never silently merged (data loss), never
  silently moved (takeover). The `(kind, ref)` primary key enforces it in the database too.
  That includes a Google identity: linking one that is on another profile is refused.
- The **last email** (and the last credential) cannot be removed. The profile page shows the
  button disabled, with the reason `GET /v1/sessions/methods` gives.
- Linking a wallet needs a fresh signature **for purpose `link`** from that wallet. A login
  signature, or a session alone, is not enough — and a link signature signs no one in.
- Removing a wallet, an email or Google ends the sessions it opened.

## Password

8 or more characters (at most 200). Hashed with scrypt (N=2^15, r=8, p=1, 32 bytes) and a
random 16-byte salt; the parameters are stored with the hash (`scrypt$N$r$p$salt$hash`), and
the comparison is constant-time. Changing it needs the current one; removing it does not (the
email is always there, so it is never the last way in).

Sign-in is `POST /v1/sessions/password` with the email. An unknown email, an account with no
password and a wrong password get one answer (`INVALID_CODE`, "that email and password do not
match"), and take the same time (a decoy hash is checked). Wrong passwords are limited: 5 per
email address in 15 minutes — known address or not, so the lock says nothing about who is
registered — and 20 per client per hour. Over the limit, even the right password waits.

## Authenticator app (TOTP)

RFC 6238: HMAC-SHA-1, 30-second steps, 6 digits, one step either side accepted. Tested against
the RFC's Appendix B vectors.

- **Setup** returns a fresh base32 secret and its `otpauth://totp/cardafin:<username>?secret=…&issuer=cardafin`
  link, once. It is only *pending* until a code from the app confirms it (within 15 minutes);
  the secret is never returned again, and setup refuses while one is on.
- **Replay**: each accepted code's step is recorded, and a code is accepted only for a newer
  step — so a code works once, even inside its own 30 seconds (one conditional `UPDATE`,
  so two racing requests get one success).
- **Second step**: with the app on, a right password, email code or Google sign-in answers
  `{ signedIn: false, needs: "totp", ticket }` and sets no cookie. `POST /v1/sessions/totp`
  with the ticket and a code finishes it. A ticket lives 5 minutes, takes 5 wrong codes, works
  once, and is stored only as a hash. Wrong codes are also limited per account (10 in 15
  minutes) across tickets.
- **Wallet signature sign-in stays one step.** A CIP-30 signature from the wallet's stake key
  is already proof of something you hold — a possession factor, like the phone. Asking for a
  second one would add friction without a second *kind* of proof.
- **Recovery codes**: 10 on enable, shown once, stored as salted SHA-256 (they carry ~50 bits
  of randomness, so a slow hash adds nothing). Each works once, in place of a code.
- **Turning it off** needs a current code (or a recovery code).
- The secret is stored as is — not encrypted, because the module has no key to encrypt it
  with yet; it is never sent back after setup. Encrypting it at rest is the next step once a
  server secret exists.

## Google

OAuth 2.0 authorization code flow with PKCE (S256) and `state`, through `ports/oauth.ts`.
These are browser navigations, not JSON calls, so they are served by `src/http/oauth-routes.ts`
in front of the router (the rules are `SignInService.oauthStart` / `oauthFinish` here):

- `start` stores the state (hashed), the PKCE verifier, the mode and — for `link` — the account,
  for 10 minutes, and sets an `HttpOnly; SameSite=Lax` binding cookie. The callback must
  present that cookie: a callback URL started in another browser (login CSRF) is refused. A
  state works once, whatever happens next.
- `link` attaches Google to the signed-in account that started it (and only that one).
- `signin`: the account that already has this Google identity; else the account that has
  Google's **verified** email (Google is attached to it); else a new account anchored on that
  email. An email Google does not verify signs no one in.
- The real adapter (`src/adapters/google/`) checks the ID token itself: RS256 signature against
  Google's published keys, issuer, audience, expiry, `email_verified`. Configured by
  `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URL`; without them the routes
  say Google sign-in is not configured. The dev console wires `FakeGoogle` instead: its
  consent page is `/dev/google` — type an email, Continue.

## Sessions: cookie for the web, bearer for apps

The original brief said stateless JWTs. With a database, opaque sessions are simpler and
revoke instantly, so: a random `cfs_…` token, stored only as a SHA-256 hash, 30 days.

- **Web** — an `HttpOnly; SameSite=Lax` cookie (`Secure` behind HTTPS); the page never sees the
  token. Cookie-backed POSTs must be JSON from the same origin (the router checks).
- **App** — `client: "app"` on sign-in returns the token in the body and sets no cookie; the
  app keeps it in its secure storage and sends `Authorization: Bearer cfs_…`. This is the hook
  for the mobile app that will hold a wallet key behind Face ID: it signs in with a wallet
  signature exactly as a browser wallet does, and gets an app session.

## Routes

| Route | Access | What it does |
|---|---|---|
| `POST /v1/sessions/email/start` | public | `{ email }` → a code by email; `{ sentTo, expiresAt }` |
| `POST /v1/sessions/email/verify` | public | `{ email, code, client? }` → signed in (creates the account if new), or `needs: "totp"` |
| `POST /v1/sessions/password` | public | `{ email, password, client? }` → signed in, or `needs: "totp"` |
| `POST /v1/sessions/totp` | public | `{ ticket, code }` — the second step; `code` is 6 digits or a recovery code |
| `POST /v1/sessions/wallet` | public | `{ nonce, domain, signature, label?, client? }` — a `login` signature → signed in, or `no-account` |
| `GET /v1/sessions/google` | public | `{ configured }` |
| `GET /v1/sessions/google/start?mode=signin\|link` | public | 302 to Google (sets the binding cookie) |
| `GET /v1/sessions/google/callback` | public | 302 to `/profile`, `/signin#totp=<ticket>`, or `/signin?error=…` (`/profile?error=…` when signed in) |
| `GET /v1/sessions/current` | public | `{ signedIn, … }` |
| `GET /v1/sessions/methods` | session | emails, password, authenticator, Google, wallets — each with `removable` and a `reason` |
| `GET /v1/sessions/list` | session | `{ sessions }`: device, how it signed in, last active, which is this one |
| `POST /v1/sessions/revoke` | session | `{ id }` — one of this account's sessions |
| `POST /v1/sessions/signout` | public | ends this session, clears the cookie |
| `POST /v1/sessions/signout-others` | session | ends every session of the account but this one |
| `POST /v1/sessions/signout-everywhere` | session | ends every session of the account |
| `POST /v1/sessions/link/wallet` | session | `{ nonce, domain, signature, label? }` — a `link` signature |
| `POST /v1/sessions/link/email/start` | session | `{ email }` → a code to that address (it cannot sign anyone in) |
| `POST /v1/sessions/link/email/verify` | session | `{ email, code, replace? }` — adds it; with `replace`, that email comes off ("change email") |
| `POST /v1/sessions/unlink` | session | `{ kind: "wallet", rewardAddress }`, `{ kind: "email", email }` or `{ kind: "google" }` |
| `POST /v1/sessions/password/set` | session | `{ password, currentPassword? }` — current needed to change one |
| `POST /v1/sessions/password/remove` | session | `{}` |
| `POST /v1/sessions/totp/setup` | session | `{}` → `{ secret, uri }`, pending until enabled |
| `POST /v1/sessions/totp/enable` | session | `{ code }` → `{ recoveryCodes }` (shown once) |
| `POST /v1/sessions/totp/disable` | session | `{ code }` — an app code or a recovery code |

Challenges come from `POST /v1/identity/challenge` (public) with `purpose` `login` or `link`.

## Tables

`sessions/001`: `accounts`, `account_credentials`, `sessions`, `email_codes`.
`sessions/002`: `sessions` gains `method`, `user_agent`, `last_seen_at`; `email_codes` gains
`purpose` (`login` | `link`); new `account_passwords`, `account_totp`,
`account_recovery_codes`, `signin_tickets`, `oauth_states`.

## Tests

`store.contract.ts` runs on SQLite (`stores.test.ts`) and Postgres
(`src/adapters/postgres/stores.pg-test.ts`); `service.test.ts` is the person-level behaviour;
`src/http/user-routes.test.ts` is the whole journey over HTTP with real signatures, and Google,
password and the authenticator app over HTTP; `totp.test.ts` has the RFC vectors and the
password hash; `src/adapters/google/google.test.ts` checks the real adapter offline.

## Done when

`npm run check` passes with the tests you add under
`src/capabilities/sessions/`, and `npm run console:probe` shows every `sessions`
route answering 200 instead of 501.


See `../README.md` for the rules every module keeps.
