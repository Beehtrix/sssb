# The command-line login is a loopback redirect with PKCE, and its client is a recipe

2026-12-19 · `feat/cli-loopback-login` · safeinsights/sssb#108

Phase 2 of personal API tokens: a CLI on the person's own machine gets a token from their browser session. The shape is
OAuth's for a native app (RFC 8252) with PKCE (RFC 7636), which an adopter's own CLI login already followed, so a CLI
written against it reads like any other.

**The flow.** The CLI listens on a loopback port, opens the app's approval page with its redirect, an `S256` challenge,
a `state` and a label; the person approves from their session; the server stores a one-time code bound to the
challenge, the redirect, the person and their active team, and answers the redirect with `code` and `state`; the page
sends the browser there; the CLI checks the state and trades the code and its verifier for a token. `plain` PKCE is
refused: the challenge rides in an address a browser's history keeps.

**Codes.** `cli_login_codes`, migration 0040: a SHA-256 of the code (never the code), the challenge, the exact
redirect, the person, the team, the token's label and life. The code's text names its tenant by id, as a token's does,
so the trade, which is nobody yet, finds the row under row-level security. A code is valid five minutes (both ends on the server's clock; the
CHECK's ten minutes is a backstop, and the take judges expiry by the database's clock), and is taken by
`DELETE … RETURNING`, so two trades of one code cannot both win and `app_user` has no
UPDATE at all. A trade whose verifier or redirect does not match spends the code (RFC 6749 4.1.2), and every failure is
one 400 `invalid-grant`. The trade also re-reads the person's standing in the team (`getMember`), so a code approved
just before their removal mints nothing after it. A take deletes any code it is handed, expired or not, and an approval
deletes the person's own expired codes; a tenant-wide sweep there would wait on an erasure holding the erased person's
rows, so a code nobody trades or follows with another approval stays, expired, until a tick sweeps it
(safeinsights/sssb#1003) or its person is erased. Approvals are bounded at 50 a day per person per team, counted from
the audit trail by the database port's clock (a code is deleted when traded), and an approval is the same guarded
single insert as a token's mint (erasure, deadline, idle timeout). Erasure deletes a person's codes;
the copy of their data lists none (a code lives minutes and becomes the token, which is listed).

**Redirects.** `http://127.0.0.1:<port>/callback` or `http://[::1]:<port>/callback` only: never `localhost` (RFC 8252
8.3: a hosts file or resolver can point it elsewhere), any port, the one path `/callback`, no user, query or fragment,
compared at the trade exactly. The path is fixed because a free one is a hazard: `//evil.example/`, or
`/evil.example/x`, sent to a local development server or path-style proxy on the CLI's port, can carry the code to that
host. With no client registration to pin a path per CLI, SSSB pins one for all; the reference client uses it. The
consent screen shows the whole redirect and names the team, by the session's slug. The server builds the redirect; the page only follows it. A link whose
redirect is not a loopback one gets no button at all, so the page can never be made to send anyone elsewhere; a
loopback link whose other parameters are bad may return `invalid_request` to the CLI, and a denial `access_denied`.

**Authorization.** The approval authorizes `create` on the person's own `PersonalToken` in their active team, and asks
for a recent second factor (ten minutes) where the deployment requires one of them: approving a command-line sign-in
is one of the guide's named step-up actions. The trade acts as nobody: it passes the authorization check by a framework
exemption for `cli-login/token/route.ts` with a `calls` gate on `redeemCliLoginCode`, as invite acceptance's
does on `acceptInvite`, backed by a fixture route; the gate matches by name, as every `calls` gate does
(safeinsights/sssb#1001). Fixture routes also mount the approval and phase 1's token handlers, so the kit's own scan
holds them to `authorize`. The token carries the approval's credential (`session`) on its
audit row, with `via: 'cli-login'`.

**Audit.** `cli-login.approved` when the person approves; the trade's record is the token's `personal-token.created`
row with `via: 'cli-login'`, so a redemption is not written twice. Refused trades write nothing: the `sign-in.failed`
verb is safeinsights/sssb#557's and #959's, running in parallel; if they ship it, refused trades are a follow-up.

**The page.** Outside the showcase's `(protected)` group, whose layout sends a signed-out visitor to sign in with no
return address, which would drop the CLI's query: the page sends them itself, with its path and query as `returnTo`.
The approval card renders inside a `main` of the glue's, for the page's one landmark. The page must not be framed by
another origin (`frame-ancestors`): framed on a sibling subdomain, Approve could be clickjacked. The showcase sends
`frame-ancestors 'self'`; the guide says so to adopters.

**The client is a recipe.** `@sssb/tools` was the other choice, but it carries esbuild and PostCSS, which no CLI should
install, and the kit carries React and Next. So the reference client is a zero-dependency script in the showcase,
`apps/showcase/scripts/cli-login.ts`, which the showcase's e2e spec drives through the whole loop (signed in, signed out
through sign-in, denied, and a non-loopback link), and SSSB's recipe `docs/recipes/cli-login.md` tells an adopter to
copy it. It binds `127.0.0.1`, answers a redirect carrying another `state` with a 400 and keeps listening (a page
probing loopback ports cannot cancel a login), follows no redirect on the trade, and refuses a plain `http` origin
other than `localhost`, `127.0.0.1` or `[::1]`.

**Not in the starter**, for the same reason as the tokens themselves (the 2026-12-18 decision on phase 1). The device
flow, for a machine with no browser, is phase 3 of safeinsights/sssb#108.
