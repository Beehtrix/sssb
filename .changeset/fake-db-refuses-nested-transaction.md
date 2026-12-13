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

**To adopt.** Nothing for most apps: code that awaited one hung already. What can turn a test red is an app that starts
such a call inside `withTenant` without awaiting it. It used to run once the transaction ended, and is now rejected: use
the callback's `trx`, or move the call after `withTenant`.
