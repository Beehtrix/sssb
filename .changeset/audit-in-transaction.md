---
'@sssb/kit': minor
---

### An audit row can commit with the change it describes

**Kind.** seam

**Action.** required

**What changed.** `recordAuditEventIn(db, trx, input)` (`@sssb/kit/db/audit`) writes an audit row through a `withTenant`
transaction you already have open, so the change and its row commit together or not at all. It takes no `tenantId`: the
row's tenant is the transaction's. `recordAuditEvent(db, input)` still opens a transaction of its own, for a change made
outside the database. `submitJob`, `createEndpoint`, `setEndpointEnabled`, `deleteEndpoint` and `recordAcceptance` take
an optional last argument, work to run in the same transaction after the write. SSSB's own database changes now record
their event this way: a team's rename and time zone, a schedule firing or being turned off, a webhook delivery's end,
and an inbound email's final status. So SSSB's own modules now import `recordAuditEventIn` where they imported
`recordAuditEvent`. A row's time is the moment it is written, no longer its transaction's start. If
the event of a webhook delivery cannot be written, the delivery is tried again, so its receiver may see it twice, under
the same delivery id, and never more than its allowed attempts.

**To adopt.** Required only where a test of yours mocks `@sssb/kit/db/audit` with a factory that names
`recordAuditEvent` and not the rest, `vi.mock('@sssb/kit/db/audit', () => ({ recordAuditEvent: vi.fn() }))`, and then runs
one of SSSB's own writers for real: `setOrgName`, `renameTeam`, `setOrgTimeZone`, `runDueSchedules`, `runDueDeliveries`,
`intakeInboundEmail`, or a personal-data request's function such as `requestErasure`. The call now fails, saying the mock has no
`recordAuditEventIn` export; `runDueSchedules` and `runDueDeliveries` say nothing and count the item as `failed`. Add the
export to the factory, or build the factory on `importOriginal`.

Everything else is optional, and nothing you have stops working. Where a route writes to the database and then calls `recordAuditEvent`, move the call into the write's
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
