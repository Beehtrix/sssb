---
'@sssb/cdk': minor
---

### `SssbApp`'s database refuses connections without TLS

**Kind.** operator

**Action.** required

**What changed.** `SssbApp` gives the Aurora cluster a cluster parameter group of its own (`DbParameters…`, family
`aurora-postgresql16`) that sets `rds.force_ssl` to 1, on both transports. Aurora PostgreSQL 16 defaults it to 0, so
until now any client of the cluster but SSSB's Lambdas (a `psql` from a bastion, a tool, another service) could connect
without TLS. The group has the cluster's removal policy, so in production it is retained with the cluster, and its
logical id is in the stateful snapshot for the production shapes.

**To adopt.** A new deployment needs nothing. On a deployed stack:

1. Move every client of the cluster other than the app's own Lambdas to TLS. After step 3 a connection without it is
   refused. On `pg` the server and the Migrator already connect with verified TLS.
2. `cdk deploy`. CloudFormation attaches the group without an interruption, and the cluster keeps serving with the
   setting not yet applied: `aws rds describe-db-clusters` shows `DBClusterParameterGroupStatus` `pending-reboot`.
3. Reboot the writer in a quiet window (`aws rds reboot-db-instance`). The database is unavailable while it restarts.
   Left alone, the setting applies at the instance's next restart instead.
4. Prove it with the `db-tls` cutover row, on `data-api` too: once the writer has rebooted, the Migrator returns
   `{ ok: true }` and the app serves. AWS's Data API guide does not say how the Data API connects to the cluster.

SSSB's deploy runbook (`docs/runbooks/deploy.md`, "Upgrading a deployed stack") has the same steps with AWS's sources.

**Now deletable.** An escape hatch of your own that attached a cluster parameter group with `rds.force_ssl` to
`SssbApp`'s cluster (an override of its `DBClusterParameterGroupName`): the construct's own group now sets it.
