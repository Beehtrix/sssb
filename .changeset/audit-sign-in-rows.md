---
'@sssb/kit': patch
---

### The audit trail records sign-ins: a session's first request in a team, and a refused personal API token

**Kind.** seam

**Action.** optional

**What changed.** SSSB writes two verbs of its own. `sign-in.succeeded` is a browser session's first request in a team,
once per session per team, by the person (subject `User`), written where the auth port resolves the session
(`auth.getCurrentUser()`, `auth.requireUser()`), never for a session still owing a required second factor or for a
credential, and only for the people the people directory's rules admit (under the provider's organizations, a person
with standing in a bound team; under a fixed org source, those the app's `peopleDirectoryRecords` admits, nobody without
one), whether or not the directory is on: `params.auth.peopleDirectory: 'off'` turns off the directory, not these
rows; its detail is a 16-hex-digit hash of the provider's session id
and, where the provider says, when the session began. `sign-in.failed` is a personal API token refused against its
stored token (revoked, expired, or its owner no longer a member of its team), by the owner with the token as the
credential, at most once per token in 15 minutes; the caller's 401 is the same either way. `AuthUser` gains an optional
`session` (`{ id, startedAt? }`, `AuthSession` from `@sssb/kit/ports/auth`): SSSB's Clerk adapter fills its id from the
session token, the simulated one gives each sign-in its own. Writing a row holds a request at most a second and never
fails one. The static demo writes its twin of `sign-in.succeeded` at sign-in.

**To adopt.** With SSSB's adapters, nothing in the code. A test of yours that expects the audit list's first row, or a
count of `audit_events` rows, after signing someone in now also finds that person's `sign-in.succeeded` row, in
simulated mode too: expect it, or filter by verb. The trail now keeps a row for each browser session's first request
in a team, naming the person and a hash of the session, for as long as it keeps the rest (`params.audit.retentionDays`),
and an erasure replaces the person in it with their pseudonym: say so in your privacy notice. An auth adapter of your
own sets `session` on the `AuthUser` it returns, the provider's id for the session the user was read from, or its
people's sign-ins are not recorded. Never write either verb yourself (an app that already does: the entry for
migration 0041), and never log `session.id`.
