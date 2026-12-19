---
'@sssb/kit': minor
---

### The audit list groups sign-ins, and shows failed ones only when asked

**Kind.** seam

**Action.** required

**What changed.** The list's filter offers SSSB's `sign-ins` group ("Sign-ins"), holding `sign-in.succeeded` and
`sign-in.failed`. Failed sign-ins are left out unless the reader asks, in every group and search: `AuditListScreen`
shows a "Show failed sign-ins" checkbox, applied with the other filters; the URL holds it as `failed=1`, which
`parseAuditListQuery` reads as `query.failed` (any other value is `invalid`, field `failed`) and `auditListQueryString`
writes after the filters, before the page; `loadAuditPage` and `filterAuditRowsInMemory` list them only for it
(`AuditRowFilter.failedSignIns`, which `listAuditEvents` from `@sssb/kit/db/audit-list` reads too). Both verbs are
labelled in SSSB's catalog (`auditTrail.actions.sign-in.*`), and a failed one shows its reason. `sign-ins` is now
one of SSSB's group ids, which an app's `auditVerbGroups` may not use: the conformance suite's `audit-seam` check fails
such a group (`group "sign-ins" is one of SSSB's own groups`), and loading the list's groups throws on it, so the audit
list does not load.

**To adopt.** If your `auditVerbGroups` in `src/app-config/audit.ts` has a group with the id `sign-ins`, give it
another id (and move its `auditGroups.sign-ins` label in every catalog to the new id), or drop it and let SSSB's group
show the sign-ins. Otherwise nothing, for a glue that rebuilds its URL with `auditListQueryString` and passes
`parseAuditListQuery`'s query to `loadAuditPage`, as the documented route does. A surface of your own that reads `audit_events` decides for
itself whether to show `sign-in.failed`; an app whose `auditVerbGroups` claims either verb takes it out of SSSB's group.
