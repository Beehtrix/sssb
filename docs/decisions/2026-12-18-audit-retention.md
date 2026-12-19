# Audit retention: the owner's definer function, a period per deployment, every row alike

2026-12-18 · `feat/audit-retention` · safeinsights/sssb#982

The maintainer decided that the framework purges audit rows older than a configured period, run by the scheduled tick
through a `SECURITY DEFINER` function, bounded per run, logged with counts, and recording an audit row of its own, and
never through an app role with DELETE on `audit_events`. These are the details decided while building it.

- **Nobody but the owner may execute the function, `app_user` included.** The brief allowed a grant to `app_user` with a
  definer exception and a proof. It is not needed, and is weaker: any route could then call the function, and a floor
  inside it (say 30 days) would let app code purge everything past 30 days in a deployment that keeps 365. The tick
  already holds the database owner's connection (the raw handle the second-factor sweep and the webhook replay store
  write through), so it names the tenant in a transaction of its own, without switching role, and calls the function as
  its owner. The coverage check sees no door, and fails the day anything grants `app_user` EXECUTE (seen failing). It
  stays `SECURITY DEFINER`, as decided, so what it does and as whom is fixed in the migration whoever is later granted
  it; its own WHERE names the tenant as well as the policy, since a superuser or pglite definer bypasses the policy
  (seen failing: without it, the proofs on pglite deleted the other tenant's rows).
- **The cut-off is the caller's.** The function takes `(p_cutoff, p_limit)` and enforces only the limit (1 to 10,000)
  and a tenant. A floor in the function would protect nothing, since its only caller could delete the rows directly,
  and it would refuse the simulated world, whose clock runs ahead of the database's. The floor, 30 days, and a ceiling
  of 36,500 are checked where the setting is read: by `SssbApp` at synth (`params.audit.retentionDays`) and by the
  server (`AUDIT_RETENTION_DAYS`), which purges nothing and says so as an error line on every tick for a value outside
  them, and never fails the tick for it.
- **The setting is a deployment parameter, not a seam export.** A period is a deployment's choice (one keeps a year as a
  product promise, another must keep seven), like the display time zone, so it is `params.audit.retentionDays`, passed
  as an environment variable, in both apps' params with the same key. No cutover row: it needs no account, and the
  params comment says what it does.
- **One batch per tenant per tick, last of the tick's work.** Each tenant, in a fresh random order, gets one transaction:
  at most 1,000 of its oldest rows past the cut-off (`AUDIT_RETENTION_BATCH`), found by a new index on
  `(tenant_id, at, id)`, then an `audit.purged` row in each org it purged, in the same transaction. No batch starts after
  25 seconds from the tick's start (`AUDIT_RETENTION_WINDOW_MS`), after the second-factor sweep, and at most 100 tenants
  have a turn (`maxAuditRetention`), both behind the tick's existing budget API. `FOR UPDATE SKIP LOCKED` keeps two
  overlapping ticks from waiting on each other or counting a row twice. A failed tenant is a warning and the rest go
  on; the purge never fails the tick, whose other work is done by then.
- **The audit row is per org, by `system:audit-retention`.** `audit_events.org_id` is NOT NULL and a team's admins read
  their own trail, so each org the batch purged gets one `audit.purged` row (subject `AuditEvent`, detail `deleted` and
  `retentionDays`), in the `team` group of the list's filter. It ages out like any other row.
- **The log line is a record line, not an alarm.** `@sssb/kit/core/log-terms` gains `RECORD_LINE_TERMS` (`auditPurged`)
  and `recordLine`, beside the warning lines. They are kept out of `log-terms.json`, which `SssbApp` reads and alarms on
  in full (a name its table lacks is alarmed on at one line), so a routine purge never pages anyone.
- **Every row goes at the same age, the evidence rows included.** The personal-copy rows (`PERSONAL_COPY_AUDIT_ACTIONS`)
  and an erasure's rows are audit rows like the rest. What must outlive them is elsewhere and untouched: the erasure log
  in storage (which the replay after a restore reads), the `personal_data_requests` rows, and `agreement_acceptances`.
  Exempting verbs would keep pseudonym-linked rows forever, against the reason for a period at all; a deployment that
  needs them longer sets a longer period. There is no legal hold: a deployment under one leaves the period undefined
  until it ends (a per-tenant hold is a follow-up, safeinsights/sssb#984).
