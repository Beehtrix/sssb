# The 0.36 release notes name every colliding object, and say what a reset or an upgraded deploy breaks

2026-12-19 · `fix/wave3-review-notes` · int-p2-wave3's review

The whole-branch review of int-p2-wave3 found the gap wave 2 had closed for migrations 0039 and 0040 open again for
0043 to 0045, a token-revoking failure mode told only in a code comment, and changesets that filed a red deploy as
optional. The changesets were corrected in place, since none had been released.

- **0043, 0044 and 0045 are Action required, and list every schema-wide name they create unguarded.** 0043: the tables
  `device_logins` and `device_login_rates`, the indexes `device_logins_pkey`, `device_logins_device_hash_unique`,
  `device_logins_user_hash_unique`, `device_logins_network_idx`, `device_logins_user_idx` and `device_login_rates_pk`
  (a named primary key, so a clash fails, where an unnamed one takes `_pkey1`), and the function
  `sssb_device_logins_decide_once()`. 0044: the table `personal_token_restore_guard` and the index
  `personal_tokens_unnoted_idx`; its check constraints are on SSSB's own tables, so "constraint" left the list. 0045:
  three indexes and `sssb_sweep_logins(integer)`. Each entry carries wave 2's step (rename on 0.35, deploy, run the
  migrator, then upgrade) and a guarded sample. 0045 was a patch with Action none; it is now a minor, as 0038 was.
- **A name collides as a relation or as a type.** Every table brings a row type of its name, so the claims recheck
  found an app's composite type `device_logins`, enum `personal_token_restore_guard` or materialized view
  `device_login_rates` failing 0043 or 0044 too; the entries said "a table, view, index or sequence", as wave 2's had.
  They now say "a relation ... or a type". A materialized view is renamed by the sample's `ALTER TABLE`. A type is not
  (`ALTER TABLE` refuses a composite type, and `to_regclass` misses an enum), and a table's block left beside an app's
  type renamed SSSB's table on a fresh database, so 0043's entry gives a type block to use in place of the table's:
  `ALTER TYPE`, only where the type is no table's row type. Run through the migrations with all three: deployed 0.35,
  fresh 0.35 and fresh 0.36 pass, and without the type blocks the upgrade fails at 0043.
- **The samples were run through SSSB's real migrations on pglite as a non-superuser owner**, by a scratch script, with
  app objects of every listed name.
  For each: deployed 0.35 plus the sample then upgraded, fresh 0.35 then upgraded, and fresh 0.36 all pass, and SSSB's
  objects keep their names (0043's trigger still calls SSSB's function). The controls fail: no rename (`relation
"device_logins" already exists`, `relation "personal_tokens_unnoted_idx" already exists`, `relation
"cli_login_codes_tenant_expires_idx" already exists`), and a sample less any one name (`device_login_rates_pk`,
  `device_logins_user_hash_unique`, `device_logins_network_idx`, a 0045 index on the app's `device_logins`, either
  function, the guard table) fails at the migration that creates it. App indexes named `device_logins_pkey` and
  `personal_token_restore_guard_pkey` alone fail nothing: SSSB's keys came out `_pkey1`. The samples compile under
  `packages/kit/tsconfig.strict.json`, and a control with a wrong argument fails (TS2559).
- **The device login's seam left Framework migrations.** `device-login.md` is the migration; `device-login-seam.md`
  holds the handlers, the two exports, the two exemptions and the page. Like wave 2's command-line login, it is Action
  required for an app with an exemption entry at, or a prefix over, `cli-login/device/route.ts` or
  `cli-login/device/token/route.ts`, or an audit verb `device-login.approved` or `device-login.denied`. Its page is at
  `/<locale>/device`, the address the start answers with (`device-login.ts`), not anywhere under the locale segment.
- **A reset beside a kept bucket is told where an operator reads.** `stepRestoreGuard` makes a missing counter row at 0,
  so a database that loses the row while storage keeps a counter above it (rebuilt beside its bucket, or 0044 rolled
  back and run again) reads as restored, and every live token in such a tenant is revoked; the server-lib test "rows
  lost beside a kept bucket" pins it. Only a code comment said to delete `personal-data-log/personal-tokens/` with a
  deliberate reset. The token seam entry and the guide's `callers-and-tokens` topic now say it, and the entry's "Now
  deletable" no longer claims a restore runbook's re-mint step goes: the guard misses a revocation no tick counted, and
  does nothing under storage `none`.
- **A `package-server` refusal that turns a deploy red is Action required.** The three changesets (links out of the
  app, dotenv files, links to secrets) were optional patches, but an app whose `public/` linked into its `node_modules`
  (in a pnpm workspace, a link into the store, outside the app) or held `.env.example` fails the deploy step until it
  acts. Probed on this branch: both are refused. Each is now a minor with the fix. `docs/runbooks/deploy.md` says what
  the command refuses and that its credential list fails open: placed `.envrc`, `.npmrc` and `id_rsa`, and links to
  `.vault-token`, `kubeconfig`, `token.json` and a `.der` key, were published in the probe.
- **Smaller corrections.** Sentry's entry is Kind operator, since a set `SENTRY_TRACE_LIFECYCLE` now does nothing. The
  credential file list names `secret` or `secrets` with the five extensions the code matches, and the `.secrets`
  directory. The device login's `via` is on the audit row, not the token's. The lint rule accepts `Promise.allSettled`,
  `race` and `any` as well as `all`, and runs in an app, never in a workspace package (the changeset and the
  `teams-and-audit` topic say so). The tour press entry is Kind seam with a To adopt: a press on a link answered with a
  204 or an attachment now shows a miss, and a `download` attribute avoids it. `kitFetch`'s entry is Kind seam: a lost
  connection throws after about 3 seconds where it rode out 70, and the attempt after a cut gets about 37 seconds, so a
  slower read still fails (the `ui` topic now says so too). The device login record's 0042 is 0044.
- **Left to the code PR.** `kit-fetch.tsx`'s comment still says a slow read "is cut once". `fix/wave3-review-code`
  fixes `attemptTimeoutMs` in the same file, so the comment is corrected there, not here.
