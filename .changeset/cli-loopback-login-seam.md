---
'@sssb/kit': minor
---

### A command-line login: a CLI gets a personal API token from the person's browser

**Kind.** seam

**Action.** required

**What changed.** SSSB ships a command-line login, its codes kept in the table framework migration 0040 adds.
`@sssb/kit/server-lib/cli-login-handlers` holds the two routes: `approveCliLoginPOST`, which the approval page posts
from the person's session (it authorizes, asks for a recent second factor where the deployment requires one, and
answers the CLI's loopback redirect with the code), and `cliLoginTokenPOST`, the trade, which acts as nobody and passes
the authorization check by SSSB's new exemption for `cli-login/token/route.ts`, whose gate is its call to
`redeemCliLoginCode`. A code is used once, and a trade whose PKCE verifier or redirect does not match spends it.
`@sssb/kit/components/cli-login/cli-login-approval` is the approval screen. Redirects are loopback ones only
(`http://127.0.0.1:<port>/callback` or `http://[::1]:<port>/callback`: no `localhost`, other path, query or fragment).
A trade re-reads the person's standing in the team, and approvals are bounded at 50 a day per person per team. New audit
verb `cli-login.approved`; the token's `personal-token.created` row says `via: 'cli-login'`, and `issuePersonalToken`
takes an optional `via` of your own.

**To adopt.** Required only of an app that already has something at SSSB's path or name. An entry for
`cli-login/token/route.ts` in your `authz-exemptions.mjs`, or a prefix over it (`cli-login/`), now overlaps SSSB's own
entry and fails the conformance suite's `authz-mutations` check; and a route of your own at
`src/app/api/cli-login/token/route.ts` is judged by SSSB's entry, not yours. Remove the entry, and either mount SSSB's
trade there in place of your own or move your own trade, with its entry, to another path. An audit verb of your own
named `cli-login.approved` is labelled and grouped as SSSB's: rename yours.

To offer the login, mount the two handlers, one line each: `src/app/api/cli-login/approve/route.ts` holds
`export { approveCliLoginPOST as POST } from '@sssb/kit/server-lib/cli-login-handlers'`, and
`src/app/api/cli-login/token/route.ts` holds
`export { cliLoginTokenPOST as POST } from '@sssb/kit/server-lib/cli-login-handlers'`. Add the approval page at
`src/app/[locale]/(account)/cli-login/page.tsx`, beside the security page, as SSSB's demonstration app does: the
reference client opens `/<locale>/cli-login`. It renders `CliLoginApproval` with the page's query and an approve call
made through your step-up hook and the session's team. Keep it outside any layout that sends a signed-out visitor to
sign in without the page's query (the `(account)` layout sends nobody anywhere), and send
`frame-ancestors 'self'` (or `'none'`) in its Content Security Policy, so no other origin frames its Approve button
(SSSB's recipe `docs/recipes/csp.md`; the guide's `callers-and-tokens` topic). Copy SSSB's reference client into your
CLI (SSSB's recipe `docs/recipes/cli-login.md`).

**Now deletable.** An app-built loopback login: its approval page and routes, its PKCE and redirect checks, and its
exemption for the trade.
