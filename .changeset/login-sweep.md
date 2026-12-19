---
'@sssb/kit': patch
---

### The scheduled tick sweeps expired command-line login codes and device login requests

**Kind.** migration

**Action.** none

**What changed.** Framework migration 0045 adds `sssb_sweep_logins`, a function only the server's own database
connection may call (EXECUTE revoked from PUBLIC and `app_user`), and indexes on `cli_login_codes`, `device_logins`
and `device_login_rates` for it. The scheduled tick calls it in each tenant after the personal-data work and before the
audit purge, starting no tenant after 24 seconds of a 30-second server limit (later by as much as a longer limit
exceeds it) and, where the audit purge runs after it, none more than 2 seconds after the sweep began: it deletes a
command-line login code nobody traded, or a device login request nobody collected, fifteen minutes after it expired,
decided or not, and a device login rate window fifteen minutes after it began, at most 1,000 rows of each
table per tenant per tick, skipping any row another transaction holds, so it never waits on an erasure. Until now an
untraded code stayed in the table, naming its person, until they approved another login or were erased, and a device
request stayed until a poll saw its end or its person was erased, or for good if its CLI stopped polling. The tick's answer says what the sweep did (`loginSweep`); a tenant whose
sweep fails is a warning, and none fails the tick. A device login rate window longer than ten minutes is now refused.
The device login's verification address and the reference client trim an origin's trailing slashes with a loop rather
than a regex that backtracks on a long run of them. The migration names only the objects it creates, so it runs the
same before or after your own migrations.
