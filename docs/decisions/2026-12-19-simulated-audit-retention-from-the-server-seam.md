# The simulated world reads the audit retention period from the server-only seam

2026-12-19 · `fix/sim-audit-retention` · plan slice 6c (finding 14: audit retention never runs under `pnpm dev`)

The period is `params.audit.retentionDays`, and the tick reads it as `AUDIT_RETENTION_DAYS`, which only the deployment
(`SssbApp`) sets, so under `pnpm dev` the daily purge deleted nothing, even with the world clock advanced past the period.

- **Where the simulated world reads it: the server-only seam's `auditRetentionDays`** (`src/app-config/server.ts`,
  `export const auditRetentionDays = params.audit.retentionDays`), not the identity seam through a `config/audit.ts`.
  The slice for `params.ports` took the identity seam because its value is read while the registry loads, by hosts that
  cannot load the server seam. The purge is read at tick time, on the server, so neither reason holds, and the server seam
  already may import `params.ts`. So there is no new config file and no agreement check against `params` (the export is
  `params`' value, read once more), and the identity seam, which the static demo bundles, gains no bytes while the
  showcase's demo budget has about 26 KB left.
- **Precedence and reach.** In a simulated world the variable still wins when it is set (a hand-set value did work before),
  and the seam is read only when it is unset or empty. Real mode never reads the seam: it takes `AUDIT_RETENTION_DAYS`
  alone, as before (`server-lib/scheduled-tick.ts`, a test sets a period on the seam in real mode and sees no purge).
- **A value the seam gets wrong is a refusal, not a guess.** The same range as the variable (a whole number from 30 to
  36,500), else an error line on every tick naming the export, and no purge. A seam that fails to load is one warning
  and no purge. An app whose seam exports none behaves as before, which is how existing apps stay as they are.
- **Both apps export it.** The starter and the showcase export `params.audit.retentionDays` (undefined in both), so their
  dev worlds keep the trail forever until an app sets a period; an adopter's existing app adds the one line.
