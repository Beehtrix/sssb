# Audit retention: the owner's definer function, a period per deployment, open requests' rows spared

2026-12-18 · `feat/audit-retention` · safeinsights/sssb#982

The maintainer decided that the framework purges audit rows older than a configured period, run by the scheduled tick
through a `SECURITY DEFINER` function, bounded per run, logged with counts, and recording an audit row of its own, and
never through an app role with DELETE on `audit_events`. These are the details decided while building it.

- **Nobody but the owner may execute the function, `app_user` included.** The brief allowed a grant to `app_user` with a
  definer exception and a proof. It is not needed, and is weaker: any route could then call the function, and a floor
  inside it (say 30 days) would let app code purge everything past 30 days in a deployment that keeps 365. The tick
  already holds the database owner's connection (the raw handle the inbound webhooks' replay store writes through, and
  under `SssbApp` the migrator and the server use one secret), so it names the tenant in a transaction of its own,
  without switching role, and calls the function as its owner. The coverage check sees no door, and fails the day
  anything grants `app_user` EXECUTE (seen failing: a GRANT added to the migration turned the kit's conformance run
  red). It stays `SECURITY DEFINER`, as decided, so what it does and as whom is fixed in the migration whoever is later
  granted it; its own WHERE names the tenant as well as the policy, since a superuser or pglite definer bypasses the
  policy (seen failing: without it, the proofs on pglite deleted the other tenant's rows). EXECUTE is revoked from
  `app_user` as well as PUBLIC (a default privilege set outside SSSB could have granted it one), and the function
  refuses any session that has switched role (`role` is not `none`), which every request transaction has, so even a
  grant made later leaves `app_user` outside (seen failing: with the check removed, the proof that grants it in a
  rolled-back transaction went red). A server role that is not the function's owner stops the purge at the first
  tenant with one warning. The run checks the 30-day floor itself as well, so a caller other than the tick cannot pass
  a shorter period.
- **The cut-off is the caller's.** The function takes `(p_cutoff, p_limit)` and enforces only the limit (1 to 10,000)
  and a tenant. A floor in the function would protect nothing, since its only caller could delete the rows directly,
  and it would refuse the simulated world, whose clock runs ahead of the database's. The floor, 30 days, and a ceiling
  of 36,500 are checked where the setting is read: by `SssbApp` at synth (`params.audit.retentionDays`) and by the
  server (`AUDIT_RETENTION_DAYS`), which purges nothing and says so as an error line on every tick for a value outside
  them, and never fails the tick for it.
- **The cut-off is the start of a UTC day.** The run cuts at the start of the UTC day the period reaches back to, so a
  day's rows reach it together and the first tick after midnight takes them. Cutting at the instant made almost every
  tick delete the few rows that had just aged out, and record a marker for each: a quiet team's trail traded its events
  for markers one for one. A row is now kept for up to a day longer than the period.
- **The setting is a deployment parameter, not a seam export.** A period is a deployment's choice (one keeps a year as a
  product promise, another must keep seven), like the display time zone, so it is `params.audit.retentionDays`, passed
  as an environment variable, in both apps' params with the same key. No cutover row: it needs no account, and the
  params comment says what it does.
- **One batch per tenant per tick, last of the tick's work.** Each tenant, in a fresh random order, gets one transaction:
  at most 1,000 of its oldest rows past the cut-off (`AUDIT_RETENTION_BATCH`), found by a new index on
  `(tenant_id, at, id)`, then one INSERT of an `audit.purged` row for each org it purged. No batch starts after 25
  seconds from the tick's start under a 30-second server (`AUDIT_RETENTION_WINDOW_MS`, later by as much as a longer
  limit exceeds it, as the tick's other windows), and at most 100 tenants have a turn
  (`maxAuditRetention`), both behind the tick's existing budget API; a tick that left the purge no time to reach any
  tenant says so in a warning. `FOR UPDATE SKIP LOCKED` keeps two overlapping ticks from waiting on each other or
  counting a row twice. A failed tenant is a warning and the rest go on; the purge never fails the tick, whose other
  work is done by then.
- **The audit row is per org, by `system:audit-retention`, and never about its own rows alone.** `audit_events.org_id` is
  NOT NULL and a team's admins read their own trail, so each org the batch purged gets one `audit.purged` row (subject
  `AuditEvent`, detail `deleted` and `retentionDays`), in the `team` group of the list's filter. The function counts the
  `audit.purged` rows it deleted apart from the rest, and the run writes no marker for an org where those were all that
  went: otherwise each marker, aging out, would write the next, one per period forever.
- **The log line is a record line, not an alarm.** `@sssb/kit/core/log-terms` gains `RECORD_LINE_TERMS` (`auditPurged`)
  and `recordLine`, beside the warning lines. They are kept out of `log-terms.json`, which `SssbApp` reads and alarms on
  in full (a name its table lacks is alarmed on at one line), so a routine purge never pages anyone.
- **Evidence rows go at their age, but a request's own rows wait for it.** The personal-copy rows
  (`PERSONAL_COPY_AUDIT_ACTIONS`) and an erasure's rows are audit rows like the rest, and exempting verbs would keep
  pseudonym-linked rows forever, against the reason for a period at all. But the personal-data service reads a
  request's own rows as its state (`auditedRequestOrg` and `auditDetails`, `packages/kit/src/db/personal-data-lookups.ts`):
  a `held` erasure with no `-held` row restarts its hold and notifies again, so purging them under a hold longer than the
  period would restart it at every run, and the erasure would never run (found in review). So the function spares the
  rows about a request that is not finished (any state but `done`, `cancelled` and `expired`, so a state added later is
  kept until the function learns it) or still has a run due (`next_run_at`), and they go at their age once it has
  nothing left to run; the proof seeds one request in each open state the service names. A finished erasure the replay
  after a restore revives writes a fresh `-replayed` row as it does (`server-lib/personal-data-replay.ts`), which is
  what its run reads; one whose `-requested` row had aged out gets it recorded again, in the org the service then
  resolves. What must outlive them is not an audit row and is untouched: the erasure log in storage, the
  `personal_data_requests` rows and `agreement_acceptances`. There is no legal hold: a deployment under one leaves the
  period undefined until it ends (a per-tenant hold is a follow-up, safeinsights/sssb#984).
