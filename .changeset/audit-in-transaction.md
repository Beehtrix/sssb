---
'@sssb/kit': minor
---

### An audit row can commit with the change it describes

**Kind.** seam

**Action.** optional

**What changed.** `recordAuditEventIn(db, trx, input)` (`@sssb/kit/db/audit`) writes an audit row through a `withTenant`
transaction you already have open, so the change and its row commit together or not at all. It takes no `tenantId`: the
row's tenant is the transaction's. `recordAuditEvent(db, input)` still opens a transaction of its own, for a change made
outside the database. `submitJob`, `createEndpoint`, `setEndpointEnabled`, `deleteEndpoint` and `recordAcceptance` take
an optional last argument, work to run in the same transaction after the write. SSSB's own database changes now record
their event this way: a team's rename and time zone, a schedule firing or being turned off, a webhook delivery's end,
and an inbound email's final status. A row's time is the moment it is written, no longer its transaction's start. If
the event of a webhook delivery cannot be written, the delivery is tried again, so its receiver may see it twice, under
the same delivery id, and never more than its allowed attempts.

**To adopt.** Where a route writes to the database and then calls `recordAuditEvent`, move the call into the write's
transaction:

```ts
await db.withTenant(tenantId, async (trx) => {
    const row = await trx.insertInto('items').values(values).returning('id').executeTakeFirstOrThrow()
    await recordAuditEventIn(db, trx, { orgId, actorUserId, action, subjectType: 'Item', subjectId: row.id })
})
```

With one of SSSB's functions, pass it along: `submitJob(db, jobs, input, (trx, job) => recordAuditEventIn(db, trx, {
orgId, actorUserId, action: 'job.submitted', subjectType: 'Job', subjectId: job.id }))`. Keep `recordAuditEvent` after a
provider call, such as a role change at the identity provider.

**Now deletable.** A hand-written insert into `audit_events` that exists to share a transaction, with its copy of the
detail checks.
