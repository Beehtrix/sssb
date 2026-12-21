# SSSB app guide: Data

Read this before writing a query, a migration, a table, a database role or function, or a paged list. It is one of the topics of SSSB's app guide, whose core (the `sssb-guide.md` your `CLAUDE.md` imports; `guide.md` in `@sssb/kit`) holds the rules every change keeps.

- Tenant-scoped queries run only inside `db.withTenant()`. `getDb()` is banned in every module under `src` and
  `config` (`sssb/no-raw-db-handle`); tests are exempt, except a route's or a screen's. A module that truly needs the raw
  client is a named entry, with its reason, in the app's `lint-exceptions.mjs`: a path relative to the app, one
  existing file per entry, never a glob or a directory.
- A change made in the database writes its audit row in its own transaction: `await recordAuditEventIn(db, trx, {...})`
  (`@sssb/kit/db/audit`) inside the `withTenant` that makes the change, so both commit or neither does. It takes no
  `tenantId`: the tenant is the transaction's. Let what it throws end the transaction, never a `catch` that carries on.
  Where SSSB makes the change for you (`submitJob`, the webhook endpoints' functions, `recordAcceptance`), pass the
  audit row as its last argument, `(trx, row) => recordAuditEventIn(db, trx, {...})`. A change a provider makes (a
  role at the identity provider) has no transaction to share: record it with `recordAuditEvent(db, {...})` once the
  call has returned. An outbound webhook event for the change is queued the same way, in its transaction:
  `await enqueueWebhookEventIn(db, trx, { orgId, kind, payload })` (`@sssb/kit/db/webhooks`), never after the commit.
- Inside `withTenant`, use only the `trx` you are handed. A second `withTenant`, a `recordAuditEvent`, or any function
  that takes `db` and opens a transaction commits apart from yours on real Postgres; the simulated database, which has
  one connection, throws.
- A list that can grow pages through `@sssb/kit/db/keyset`, never a hand-rolled `LIMIT`/`OFFSET`. Parse the cursor
  with `parseDbKeysetCursor` and answer 400 when it is `invalid`; clamp the page size on the server; fix the
  `orderBy` column per route, never from the client. `orderBy` is optional for a table with a `created_at` and required
  for one without (one whose time column has another name); when you pass it, type `build`'s parameter
  (`(trx: Transaction<DB>) => …`) so TypeScript reads the table before it checks the column.
- The keyset's order column is a NOT NULL `timestamptz` (`created_at` unless `orderBy` names another). A list in the
  order of a date of your own (a visit's day) keeps a `timestamptz` column for it, written with the date (its midnight
  UTC, say), and orders by that; ordering by `created_at` instead lists by when rows were written, not by that date.
- A count arrives as a string: `count(*)`, `sum` of an integer and every `bigint` column are `int8`, which `pg` and the
  RDS Data API return as digits (a number cannot hold them all), and the simulated database and your unit tests return
  the same. Type it `eb.fn.countAll<string>()` and wrap it in `Number(...)` where you read it, never `row.n === 0` or
  `total + row.n`. `numeric` is a string too, `bytea` a `Buffer`, `date` a `'2026-10-03'` string. The conformance suite's
  RLS proofs read one row of these on every engine and fail a driver that drifts.
- App migrations live in `src/app-config/db/migrations/`, numbered 1001 and up (0001–0999 are the framework's), and
  are listed in `src/app-config/db/migrations/index.ts`. A new tenant table copies the RLS pattern of
  `src/app-config/db/migrations/1001_items.ts`, the generated app's first migration (once you have removed it, read it
  in SSSB's repository at your release), and its isolation proofs go in `src/app-config/db/rls-proofs.ts`.
  Grant `app_user` only the row privileges a route needs (SELECT, INSERT, UPDATE, DELETE), never `GRANT ALL`: TRUNCATE
  ignores row-level security, and the RLS coverage check fails it, TRIGGER, REFERENCES and MAINTAIN. It also holds
  each permissive policy's expressions to that migration's predicate,
  `tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid`, alone or ANDed with more. A policy
  that isolates another way (through a join) is named with its reason in `rlsPolicyExceptions`, exported from
  `src/app-config/db/rls-proofs.ts` (`RlsPolicyExceptions`, `@sssb/kit/db/rls-proofs`), and proved there. Never grant
  a partition to `app_user`: query its parent, whose policies apply.
- A `SECURITY DEFINER` function runs as its owner, past row-level security, and EXECUTE on a new function goes to
  PUBLIC. So a migration that defines one revokes it (`REVOKE EXECUTE ON FUNCTION public.note_change() FROM PUBLIC`;
  a trigger still fires), or the RLS coverage check fails it, whatever schema it is in and whatever role passes
  `app_user` the EXECUTE. It fails one under an aggregate, a type or an operator family even when revoked, since
  Postgres calls those without asking the caller; and an invoker function whose settings carry `SET role`, which
  switches role as it runs. Where a route must call one, grant EXECUTE to `app_user` alone, name the function by its
  signature as the failure prints it, with its reason, in `rlsDefinerExceptions` beside `rlsPolicyExceptions`
  (`RlsDefinerExceptions`, `@sssb/kit/db/rls-proofs`), and prove there that it keeps to the request's tenant. An eraser
  `createPersonEraser` writes needs no entry: `provePersonEraser` proves it, and the check fails one nothing proves.
  Any other `SECURITY INVOKER` function runs as `app_user`, and the check does not read it. Never switch role in a
  function's body or a route (`SET ROLE`, `RESET ROLE`): inside `withTenant` that leaves `app_user` for the
  connection's own role, and no check can see it.
- A role is cluster-wide, so a migration that creates one of the app's own creates it only where it does not exist
  yet: a `DO` block that runs `CREATE ROLE reviewer NOLOGIN` only when
  `NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'reviewer')`. Keep it an ordinary role, before and after every
  migration: NOLOGIN, never CREATEDB, CREATEROLE, SUPERUSER, BYPASSRLS or REPLICATION, granted no privilege on a server
  parameter (`GRANT ... ON PARAMETER`), the owner of no database or tablespace, and a member of no role (at any depth)
  but `app_user` and the app's other named roles (`GRANT reviewer TO app_user` is fine;
  `GRANT pg_read_all_data TO reviewer` is not). Leave the framework's `app_user` ordinary too, since every later owner
  gets ADMIN on it as well: never change its attributes, give it no parameter privilege, database or tablespace, and grant it only
  the app's named roles, never a `pg_*` one; every migrate refuses an `app_user` that is not ordinary, owns a relation,
  schema, function or type, or is a member of a role that owns one or migrates, and a named role that is not ordinary, and says why. Name your role in `appRoles`, exported beside `appMigrations` from
  `src/app-config/db/migrations/index.ts`: `export const appRoles = ['reviewer'] as const`. The contract tests' owner
  pass grants a later database owner ADMIN on exactly those roles and `app_user`, as Aurora's master user holds on a
  role it created, and refuses a role that is not ordinary; the conformance suite's `app-roles` check fails a role the
  migrations create and `appRoles` does not name, a name they do not create, and a named role or `app_user` they leave
  more than ordinary. Never name `app_user` or a `pg_*` or `rds_*` role.
- After any migration or database change, run the contract tests on real Postgres (`pnpm test:contract` from the
  workspace root). After renumbering or renaming a migration, wipe
  the local `.data` first.
- The simulated database is one connection behind a mutex, so transactions never overlap under `pnpm dev` or in unit
  tests, and a race (two mints at the same instant that both pass a count, a `FOR UPDATE` or `SKIP LOCKED` path) cannot
  show there; a deployment's pooled connections can overlap at READ COMMITTED. Prove a path that depends on it with the
  contract tests on real Postgres (`pnpm test:contract`).
