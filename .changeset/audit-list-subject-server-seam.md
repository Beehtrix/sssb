---
'@sssb/kit': minor
---

### `auditListSubjectFor` and `canReadAuditList` are async, and the server seam may name the list's subject

**Kind.** seam

**Action.** required

**What changed.** The server-only seam (`src/app-config/server.ts`) may now export `auditListSubject`
(`ServerAuditListSubjectOf` from `@sssb/kit/core/audit-list`), which may answer with a promise, so an app under a fixed
org source can name the audit list's readers from its deployment's parameters or its own data. The audit seam's
`auditListSubject` keeps working; an app that exports it from both seams has the list refused, and so does a server seam
that fails to load, where `canReadAuditList` answers false (as it does, with a warning, for an export that throws,
rejects or is refused). So `auditListSubjectFor(user)` and `canReadAuditList(user)` from
`@sssb/kit/server-lib/audit-list` now return promises. The conformance suite's `audit-seam` check judges the server
seam's export too, and takes a new `auditListSubject` option for a server seam that does not load under Vitest: without
it, such a seam whose source exports `auditListSubject` fails the check.

**To adopt.** Await both wherever you call them: `authorize(user, user.orgSlug, 'read', await auditListSubjectFor(user))`
in the audit list's route and page, and `if (!(await canReadAuditList(user))) redirect(...)`. A link that reads
`canReadAuditList(user) ? href : null` becomes `(await canReadAuditList(user)) ? href : null`: without the `await` the
promise is always truthy and the link is offered to everyone. If your server seam exports `auditListSubject` and does
not load under Vitest, pass the same function over your fakes:
`conformanceSuite({ appDir, auditListSubject: (user) => ... })`.
