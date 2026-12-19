---
'@sssb/kit': patch
---

### The audit list says how an actor came: a badge for an API token, a service key or an email

**Kind.** seam

**Action.** optional

**What changed.** The audit list reads each row's `credential_kind`, so `AuditListRow`, `AuditListItem` and the rows a
detail hook is handed (`AuditHookRow`) carry `credentialKind`: `session`, `api-token`, `service-key`, `inbound-email`,
a kind of the app's own, or null where the writer recorded none. `AuditListScreen` shows a badge after the line for any
kind but `session` ("by API token", "by service key", "by email", and "by another credential" for an app's own kind),
worded from the framework's catalog (`auditList.credential.*`, which an app may override), never the kind's own text.
`auditCredentialLabelKey(kind)` from `@sssb/kit/core/audit-list` gives the key, for a surface of your own. A write made
by a person who called with a personal API token records `api-token` when its audit row spreads `auditActorOf(actor)`
(`@sssb/kit/db/audit`) with the `actor` `requirePersonCaller` resolved.

**To adopt.** Nothing, for SSSB's list. A route of your own that writes on behalf of a token caller records the
credential by spreading `...auditActorOf(actor)` into `recordAuditEventIn` rather than writing `actorUserId` alone. A
detail hook may read `row.credentialKind`.
