---
'@sssb/kit': minor
---

### The simulated database refuses a transaction inside a transaction

**Kind.** seam

**Action.** required

**What changed.** In simulated mode, code inside a `withTenant` callback that asks for a connection of its own (a nested
`withTenant`, a function that opens one such as `recordAuditEvent`, or a `getDb()` read) now throws, naming the fix.
Awaited, it used to hang for good, since the simulated database has one connection; on real Postgres it ran in a separate
transaction, which is the mistake the error points at. Real adapters are unchanged.

**To adopt.** Nothing for most apps: code that awaited one hung already. Two shapes can turn a test red. An app that
starts such a call inside `withTenant` without awaiting it (it used to run once the transaction ended) sees it rejected:
use the callback's `trx`, or move the call after `withTenant`. And a test that mocks `@sssb/kit/db/audit` with a factory
naming only `recordAuditEvent`, then runs one of SSSB's own writers for real (`setOrgName`, `setOrgTimeZone`,
`runDueSchedules`, `runDueDeliveries`, `intakeInboundEmail`, or the personal-data requests' functions such as `requestErasure`), must add `recordAuditEventIn` to its factory, or build it on
`importOriginal`.
