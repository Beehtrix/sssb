---
'@sssb/kit': minor
---

### The RLS coverage check fails a SECURITY DEFINER function `app_user` may execute

**Kind.** seam

**Action.** required

**What changed.** A `SECURITY DEFINER` function runs as its owner, past row-level security and the grants `app_user`
holds, and Postgres gives EXECUTE on a new function to PUBLIC unless a migration revokes it. So one defined in a
migration that revokes nothing was a door past every tenant table's isolation (safeinsights/sssb#538), and the coverage
check, which read only relations, stayed green. The check (the conformance suite's `rls-pglite` and the contract
runner's `contract-rls`) now also fails every `SECURITY DEFINER` function or procedure, in any schema but
`information_schema` and the `pg_` ones, that `app_user` can reach: one it may execute, by PUBLIC's grant, its own or
a role's it belongs to (inheriting or not), and one Postgres calls for it without checking EXECUTE, which revoking does
not close (an aggregate's, a type's, a range type's or an operator family's support functions, the functions of an
operator family's operators, an operator's estimators, a function's planner support). An invoker function whose
settings carry `SET role` or `session_authorization` is held the same. Three kinds pass: SSSB's own
(`sssb_erase_person`); one your app names, with its reason, in a new optional export of
`src/app-config/db/rls-proofs.ts`, `rlsDefinerExceptions`, typed `RlsDefinerExceptions` from
`@sssb/kit/db/rls-proofs`; and an eraser `createPersonEraser` wrote, `sssb_erase_from_<table>`, provided
`provePersonEraser` proves it in the same run (one nobody proves fails, after the proofs). Any other `SECURITY INVOKER`
function runs as `app_user`, so the check does not read it.

**To adopt.** Run the conformance suite. For each function it names, revoke EXECUTE where `app_user` need not call it
(a trigger function included: a trigger fires whoever may execute its function), in a new migration:

```ts
await sql`REVOKE EXECUTE ON FUNCTION public.note_change() FROM PUBLIC`.execute(db)
```

Or make it `SECURITY INVOKER` (for one under an aggregate, a type or an operator family, revoking does not help, and
the failure says so), or drop a function's `SET role`. Where a route must call a definer function, keep its EXECUTE to
`app_user` alone, name it by its signature as the failure prints it, and prove in `appRlsProofs` that it keeps to the
request's tenant:

```ts
import type { RlsDefinerExceptions } from '@sssb/kit/db/rls-proofs'

export const rlsDefinerExceptions: RlsDefinerExceptions = {
    'public.audit_digest(uuid, integer)': 'reads only the tenant app.current_tenant names; proved below',
}
```

An eraser from `createPersonEraser` needs no entry, only its `provePersonEraser` call, handed the context
`appRlsProofs` was given; an eraser you prove another way takes an entry instead. An entry that excuses nothing fails as
stale.

**Now deletable.** A test of your own that reads `pg_proc` to check that your definer functions are not executable by
PUBLIC.
