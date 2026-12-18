---
'@sssb/kit': minor
'@sssb/create': minor
---

### The conformance suite fails an audit verb with no label in some locale

**Kind.** seam

**Action.** required

**What changed.** The `audit-seam` check has a new test: every verb of your `AppAuditAction` must have a plain-text
label in every locale's catalog, at `auditActions.<verb>` read as next-intl reads a key, each dot a level of nesting. A
dotted verb such as `visit.created` is labelled `{ "auditActions": { "visit": { "created": "…" } } }`; a key holding
`"visit.created"` whole never resolves, and the audit list then shows the bare verb. The check reads the verbs from
`src/app-config/audit.ts` with TypeScript, so `AppAuditAction` must be `never` or a union of string literals (a
`string` or a template literal type fails it: its verbs cannot be listed). The guide's audit bullet shows the nested
form.

**To adopt.** Run the conformance suite. For each verb it names, add the label in each catalog it names, nested by
the verb's dots, and move any flat key (`"visit.created": "…"`) into that form. If `AppAuditAction` is wider than a
union of literals, list its verbs. An app whose `AppAuditAction` is `never` passes as it is.

**Now deletable.** A test of your own that renders an audit row to catch an unlabelled verb.
