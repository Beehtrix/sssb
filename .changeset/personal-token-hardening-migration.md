---
'@sssb/kit': minor
---

### Framework migration 0044: personal tokens' second-factor mark and restore guard

**Kind.** migration

**Action.** required

**What changed.** Migration 0044 adds two columns to `personal_tokens`: `second_factor` and `revocation_noted`, with a
partial index `personal_tokens_unnoted_idx`. `revoked_reason` gains `restore` and `second-factor`. It adds
`cli_login_codes.second_factor` and `device_logins.second_factor` (0043's table, whose decide-once trigger function
it replaces to hold the mark as decided), and creates `personal_token_restore_guard`, a tenant-scoped table under the
standard policy. Every existing token reads `second_factor = false`: nothing recorded whether its session had passed a second
factor. So on a deployment that already requires a second factor of a token's person, the token is revoked on its next
use after the upgrade, and the person mints again; elsewhere, that happens once the requirement reaches them.

**To adopt.** Required only of an app that already has a table, index or constraint with one of these names: rename
yours before upgrading. Otherwise the migration runs with the others, and an app migration needs no reordering. Where
`AUTH_SECOND_FACTOR` is on, or before you turn it on, tell the people it covers that their tokens will need minting
again.
