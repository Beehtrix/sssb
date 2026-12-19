# The auth port gets a contract suite of SSSB's own, inside what ADR-0015's second addendum accepts

2026-12-19 · `fix/auth-fake-parity` · safeinsights/sssb#1064

`packages/kit/src/adapters/auth-port-contract.test.ts` holds both auth adapters to one table: the fake, and Clerk's
adapter over an in-memory Clerk that does what Clerk documents. Each runs bare and wrapped as a multi-tenancy
deployment wraps it, since that is where a person is placed. It covers `getMember` (standing, `memberSince`, the null
cases, another tenant's team), `listMembers`, `createInvite` (with a session, without one, and through a handler's
`ctx.auth`), accepting an invitation (a new invitee placed in their team, an account of another tenant kept in its
own), `updateProfile`'s validation, and the verified address a grant by address needs. The personal-data methods keep
their own table, `packages/kit/src/adapters/account-methods.test.ts`, whose pattern this grows.

**It fits ADR-0015 as accepted.** The second addendum accepts the principle that every arrangement states the
guarantee it makes and proves it, and that "a port's contract suite is written against the port, never against a
vendor"; it leaves the published `@sssb/kit/testing/ports` suites, their runner and their `sssb doctor` check to be
built with named adapters, when an adopter needs them. This suite is written against the port and is SSSB's own test:
not published, no runner, no doctor check, and nothing an app must run. When named adapters are built, its table is
the auth suite's starting point.

**Where the adapters differ on purpose, the world says so** rather than the table skipping the case: the fake gives no
`memberSince` (safeinsights/sssb#1034), and the bare fake invites with no session (a demo preset's replay does).

**What it cannot prove** stays a cutover row: what a real Clerk instance answers (`auth-dev`, `auth-tenancy`), and
anything in Clerk's browser flows (the ticket form's second step has its own test, `accept-invite-form.test.tsx`).
