---
'@sssb/kit': minor
---

### Framework migration 0042: personal tokens' second-factor mark and restore guard

**Kind.** migration

**Action.** required

**What changed.** Migration 0042 adds two columns to `personal_tokens`: `second_factor` and `revocation_noted`, with a
partial index `personal_tokens_unnoted_idx`. `revoked_reason` gains `restore` and `second-factor`. It adds
`cli_login_codes.second_factor`, and creates `personal_token_restore_guard`, a tenant-scoped table under the standard
policy. Every existing token reads `second_factor = false`, so once the deployment requires a second factor of its
person, it is revoked on its next use and the person mints again.

**To adopt.** Required only of an app that already has a table, index or constraint with one of these names: rename
yours before upgrading. Otherwise the migration runs with the others, and an app migration needs no reordering. Before
turning `AUTH_SECOND_FACTOR` on, tell the people it covers that their tokens will need minting again.
