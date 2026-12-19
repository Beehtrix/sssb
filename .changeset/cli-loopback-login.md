---
'@sssb/kit': minor
---

### Framework migration 0040 adds `cli_login_codes`, the one-time codes of a command-line login

**Kind.** migration

**Action.** required

**What changed.** Framework migration 0040 adds `cli_login_codes`, the one-time codes of a command-line login: a SHA-256
of each code (never the code), the PKCE challenge, the loopback redirect, the person, their team, and the token's label
and life, valid for five minutes. It is tenant-scoped under the standard forced policy, and `app_user` may insert, read
and delete a code but never change one; `sssb_erase_person` is replaced to delete a person's codes when they are erased.
It creates, unguarded, these schema-wide names: the table `cli_login_codes`, the index of its primary key
`cli_login_codes_pkey`, its unique constraint (an index) `cli_login_codes_hash_unique`, and the index
`cli_login_codes_owner_idx`. Its check and foreign-key constraints and its policy are named on its own table alone. What
the app mounts is the entry "A command-line login: a CLI gets a personal API token from the person's browser", under
Seam changes.

**To adopt.** Required only of an app whose database already has a table or index of one of those names (an app that
built its own command-line login is the likely one; an index `cli_login_codes_pkey` alone fails nothing, since SSSB's
primary key then takes the next free name, `cli_login_codes_pkey1`). On such a database 0040 fails and the upgrade's
migrate stops; on a fresh one, 0040 runs first and your own migration fails instead. Rename yours in a release still on
0.34, deploy it and run its migrator, then upgrade, as the entry for migration 0039 shows for `personal_tokens`: change
the migration that creates yours to create it under the new name, add one that renames `cli_login_codes` (and whichever
of `cli_login_codes_pkey`, `cli_login_codes_hash_unique` and `cli_login_codes_owner_idx` yours holds) only where the new
name is not there yet, and rename it wherever your app names it. Apart from such a name, the migration names only the
objects it creates or replaces, so it runs the same before or after your own migrations.

**Now deletable.** An app-built loopback login's code table and the migration that created it, once nothing reads it.
