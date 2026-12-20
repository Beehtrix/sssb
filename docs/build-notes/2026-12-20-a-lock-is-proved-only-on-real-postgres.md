# A lock is proved only on real Postgres

2026-12-20 · `feat/token-cap-and-revoke-in` · safeinsights/sssb#1075

The personal-token mint now takes an advisory lock per person per team (`family.lockKey`), so two mints at the same
instant cannot both pass the cap. Its race proofs (`proveCap` in `packages/kit/src/db/personal-tokens-proofs.ts`) run
everywhere the framework's proofs run, but pass trivially on pglite: the simulated database is one connection behind
a mutex, so its transactions never overlap. Only the contract suite's passes (`pg` and the RDS Data API emulator,
superuser and owner) exercise the lock. Seen red there with the lock taken out: 19 failures across the passes, such as
4 live tokens against a cap of 2, and 6 stored against a refusing cap of 3; green with it.

Lesson: a guarantee about two requests at the same instant is proved by `pnpm test:contract` alone. Take the guard
out, watch the contract proof go red, put it back; a unit run proves nothing about it.

A second lesson, from review: a type an app's `config/` imports from a server module of the kit pulls that module's
graph into every program that reads `config/params.ts`, the infra program included: `tsc -p apps/starter/infra
--listFilesOnly` listed 6,337 files with such an import and 2,824 without it, and the generated workspace's test of that
program ran out of buffer. Keep `config/` free of kit imports, as `config/ports.ts` is.
