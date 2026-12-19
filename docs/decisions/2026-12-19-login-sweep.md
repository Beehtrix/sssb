# The login sweep is an owner-only function on the tick, with a fifteen-minute grace

2026-12-19 · `fix/login-code-sweep` · safeinsights/sssb#1003, safeinsights/sssb#1010

Phase 2's untraded command-line login codes (`cli_login_codes`, 0040) stayed in their table after they expired until
their person approved again or was erased; phase 3's device requests (`device_logins`, 0043) were deleted only by a
poll that saw their end or with their person, and its rate windows (`device_login_rates`) only by an erasure, which
deletes its person's lookup window. The scheduled tick now sweeps all three
(migration 0045, `packages/kit/src/server-lib/login-sweep.ts`).

**An owner-only definer, not a grant.** `app_user` already has DELETE on the three tables, but the sweep must skip a row
another transaction holds (an erasure deletes its person's codes and holds them until its pass commits; a sweep that
waited would stall the tick behind it), and `FOR UPDATE SKIP LOCKED` needs UPDATE on the table, which 0040 gives
`app_user` none of on `cli_login_codes`, on purpose. Granting it would let a request transaction rewrite what a person
approved. So it is `sssb_sweep_logins(p_limit)`, `SECURITY DEFINER`, EXECUTE revoked from PUBLIC and `app_user`,
refusing a session that has switched role: the audit purge's shape (0038), called the same way over the raw handle
with the tenant set and no role. No route can sweep, and the coverage check sees no door.

**The grace: fifteen minutes past expiry, by the database's clock.** Neither the trade nor the poll can use a row past
its expiry (the trade answers an expired code as an unknown one; the poll checks expiry before it reads a decision), so
the sweep could delete at once without changing what any caller gets but in two cases: a poll that read an approval a
moment before its expiry and claims it a moment after, and a CLI polling at its slowest (sixty seconds) after expiry,
which should hear `expired_token`, not `invalid_grant`. Fifteen minutes covers both with room, and is the device
request's own longest life (its CHECK), so one number serves the three tables. Rate windows go fifteen minutes after
they begin; every window is a minute, and `hitDeviceLoginRate` now refuses one longer than ten, so none is still
counting when it goes.

**A decided request the CLI never collected stays exactly as long as an undecided one.** An approval names its person
and could mint a token that acts as them, but only until the request expires: the poll answers `expired_token` for an
expired request whatever its decision. Keeping it longer would keep only the person's id, so it goes with the rest,
fifteen minutes after its expiry. A denial goes the same way.

**Where in the tick.** After the personal-data work and before the audit purge, starting no tenant after 24 seconds
(`LOGIN_SWEEP_WINDOW_MS`; later by as much as a longer server limit exceeds 30), so the purge keeps at least the last
second of its window and a batch started last has six seconds to end. A batch is one transaction of three bounded
DELETEs, at most 1,000 rows of each table (`LOGIN_SWEEP_BATCH`), each found by a new index on the tenant and the
expiry (or the window's start), so a tick costs one short transaction per tenant whether or not anything is dead.
Before the purge, because what it deletes names a person and lived minutes, where an audit row a tick leaves is a day
past its period at most. The tenants go in a fresh random order, at most 100 per tick; what a tick leaves, a later one
takes. A batch is a transaction even for a tenant with nothing dead, about four calls on the RDS Data API, so where the
purge runs after it the sweep also stops starting batches 2 seconds after it starts (`LOGIN_SWEEP_SLICE_MS`, a review
finding): a deployment with many tenants then sweeps a fresh random set each tick, and the purge keeps the rest of its
window. Where no period is set nothing runs after the sweep, and it keeps its whole window. The personal API tokens'
restore guard (safeinsights/sssb#991) runs before it, inside the personal-data work, with a slice of its own. It writes no audit row: a login nobody used is not something a team did, and its approval has its row already.

**Proofs.** The shared suite (`packages/kit/src/db/login-sweep-proofs.ts`) proves the grants, the role guard, the tenant,
the grace, the bound and the order on every engine and pass. That it never waits on an erasure takes two transactions
at once, which pglite cannot hold, so it is proved on real Postgres (`packages/kit/src/adapters/real/db.contract.test.ts`):
a running `sssb_erase_person` holds its person's code, and a sweep on another connection returns at once with everyone
else's, then takes the held one after the erasure rolls back.

**Also.** The device login's verification address (`packages/kit/src/server-lib/device-login.ts`) and the reference
client's device mode (`apps/showcase/scripts/cli-login.ts`) trimmed an origin with `/\/+$/`, which backtracks over a
long run of slashes that does not end the string; both use a loop now, as the client's loopback mode already did.
