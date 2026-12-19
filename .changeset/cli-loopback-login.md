---
'@sssb/kit': minor
---

### A command-line login: a CLI gets a personal API token from the person's browser

**Kind.** migration

**Action.** optional

**What changed.** Framework migration 0040 adds `cli_login_codes`, the one-time codes of a command-line login: a
SHA-256 of each code (never the code), the PKCE challenge, the loopback redirect, the person, their team, and the
token's label and life, valid for five minutes. It is tenant-scoped under the standard forced policy, and `app_user` may
insert, read and delete a code but never change one; `sssb_erase_person` is replaced to delete a person's codes when
they are erased. `@sssb/kit/server-lib/cli-login-handlers` holds the two routes: `approveCliLoginPOST`, which the
approval page posts from the person's session (it authorizes, asks for a recent second factor where the deployment
requires one, and answers the CLI's loopback redirect with the code), and `cliLoginTokenPOST`, the trade, which acts as
nobody and passes the authorization check by SSSB's new exemption for `cli-login/token/route.ts`, whose gate is its call
to `redeemCliLoginCode`. A code is used once, and a trade whose PKCE verifier or redirect does not match spends it.
`@sssb/kit/components/cli-login/cli-login-approval` is the approval screen. Redirects are loopback ones only
(`http://127.0.0.1:<port>/callback` or `http://[::1]:<port>/callback`: no `localhost`, other path, query or fragment).
A trade re-reads the person's standing in the team, and approvals are bounded at 50 a day per person per team. New audit verb
`cli-login.approved`; the token's `personal-token.created` row says `via: 'cli-login'`, and `issuePersonalToken` takes an
optional `via` of your own. The migration names only the objects it creates or replaces, so it runs the same before or
after your own migrations.

**To adopt.** To offer it, mount the two handlers, one line each:
`src/app/api/cli-login/approve/route.ts` holds
`export { approveCliLoginPOST as POST } from '@sssb/kit/server-lib/cli-login-handlers'`, and
`src/app/api/cli-login/token/route.ts` holds
`export { cliLoginTokenPOST as POST } from '@sssb/kit/server-lib/cli-login-handlers'`. Add a page at
`src/app/[locale]/…/cli-login/page.tsx` that renders `CliLoginApproval` with the page's query and an approve call made
through your step-up hook and the session's team, outside any layout that sends a signed-out visitor to sign in without
the page's query, and framed by no other origin (the guide's `callers-and-tokens` topic). Copy SSSB's reference client into your CLI (SSSB's recipe
`docs/recipes/cli-login.md`).

**Now deletable.** An app-built loopback login: its code table and migration, its approval page and routes, and its
PKCE and redirect checks.
