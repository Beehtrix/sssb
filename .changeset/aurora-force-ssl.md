---
'@sssb/cdk': minor
'@sssb/create': minor
---

### `SssbApp`'s database refuses connections without TLS

**Kind.** operator

**Action.** required

**What changed.** `SssbApp` gives the Aurora cluster a cluster parameter group of its own (`DbParameters…`, family
`aurora-postgresql16`) that sets `rds.force_ssl` to 1, on both transports. Aurora PostgreSQL 16 defaults it to 0, so any
client of the cluster but SSSB's own Lambdas (a `psql` from a bastion, a tool, another service) could connect without
TLS. The group's logical id is pinned in the stateful snapshot, and it has the cluster's removal policy.

**To adopt.** A new deployment needs nothing. Upgrading a deployed stack: move every other client of the cluster to TLS,
then `cdk deploy`, which attaches the group (CloudFormation lists that as no interruption); the setting applies once you reboot the writer
(`aws rds reboot-db-instance`), a short outage, or at its next restart. Then prove the row `db-tls` of SSSB's cutover checklist
(`docs/cutover-checklist.md` in its repository), on `data-api` too: AWS's Data API guide does not say how the Data API connects to the cluster.
