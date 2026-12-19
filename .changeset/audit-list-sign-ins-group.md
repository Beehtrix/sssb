---
'@sssb/kit': patch
---

### The audit list groups sign-ins, and shows failed ones only when asked

**Kind.** seam

**Action.** optional

**What changed.** The list's filter offers SSSB's `sign-ins` group ("Sign-ins"), holding `sign-in.succeeded` and
`sign-in.failed`. Failed sign-ins are left out unless the reader asks, in every group and search: `AuditListScreen`
shows a "Show failed sign-ins" checkbox, applied with the other filters; the URL holds it as `failed=1`, which
`parseAuditListQuery` reads as `query.failed` (any other value is `invalid`, field `failed`) and `auditListQueryString`
writes after the filters, before the page; `loadAuditPage` and `filterAuditRowsInMemory` list them only for it
(`AuditRowFilter.failedSignIns`, which `listAuditEvents` from `@sssb/kit/db/audit-list` reads too). Both verbs are
labelled in SSSB's catalog (`auditTrail.actions.sign-in.*`), and a failed one shows its reason.

**To adopt.** Nothing, for a glue that rebuilds its URL with `auditListQueryString` and passes `parseAuditListQuery`'s
query to `loadAuditPage`, as the documented route does. A surface of your own that reads `audit_events` decides for
itself whether to show `sign-in.failed`; an app whose `auditVerbGroups` claims either verb takes it out of SSSB's group.
