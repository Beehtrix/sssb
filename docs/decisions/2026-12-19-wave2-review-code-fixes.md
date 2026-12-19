# The code fixes from int-p2-wave2's whole-branch review

2026-12-19 · `fix/wave2-review-code` · int-p2-wave2's review

The review of the integration branch found two code bugs (B1, B2) and three cheap fixes. Each fix came with a test seen
red on the code before it.

- **B1, `sign-in.failed` had no aggregate bound.** Each token's own limit (one row in 15 minutes) holds, and three
  bounds join it:
    - **A per-person cap of about 20 rows per team, and a team backstop of about 500, in the same 15-minute window**
      (`FAILED_SIGN_IN_OWNER_CAP`, `FAILED_SIGN_IN_TEAM_CAP`, `db/sign-ins.ts`). The first version had only a team
      cap of 100. The branch's Fable look showed that one member replaying their own dead tokens (50 mints a day, each
      recordable for a week) could hold it full and silence every other refusal in the team, the `standing` row
      included. So the per-person cap binds, and the team's is only the backstop that keeps the trail bounded (about
      48,000 rows a day, which the retention purge keeps up with). Twenty of one person's dead tokens tried against a
      team in fifteen minutes is past honest use. A `standing` refusal is never capped: the live-token limit bounds it,
      and the token is revoked after it, so a capped one would never be written.
    - Both checks are in the insert's own `WHERE`, each counting at most its cap's rows through 0029's
      `audit_events_org_at_id_idx` (`tenant_id, org_id, at`). So there is no new index and no change to 0041, which
      local worlds have already applied.
    - **Not atomic, by choice.** Under READ COMMITTED each statement counts from a snapshot taken when it starts. An
      advisory lock in the same statement would not help, and one taken in an earlier statement would serialize every
      refusal of a team and hold a lock before the insert, which the writers' guard avoids. So the code, the changeset
      and the guide say "about": a window can pass a cap by about as many refusals as were written at the same instant.
      On pglite, with its one connection, it never passes.
    - The outcome is `capped`. The process logs it at most once a minute, naming each team by its org id with a count.
      An org id names no person, and the trail itself names who filled the window.
    - **No row for a token that stopped more than 7 days ago** (`DEAD_TOKEN_RECORDED_DAYS`, `db/personal-tokens.ts`),
      judged by the server's clock (a skew of minutes moves nothing at a week; the database family has no interval helper) on `revoked_at` or `expires_at`, whichever came first. The first week of refusals
      tells the person and the team that a forgotten script still holds the token. After that, the same refusals say
      nothing new.
    - **No row for a token revoked because its owner left the team** (`revoked_reason` `standing` or `member-removed`,
      already on the row since 0039, so no migration), added after the review. A removed member's refusals are
      not theirs to write into the team's trail. The refusal that found them gone still writes its single `standing`
      row, from `standingLost`, before it revokes. A token that expired before its owner left is not revoked for the
      leaving (`revokePersonalTokensInTeam` skips expired ones), so it is bounded by the age-out and the cap, not by
      this rule.
    - The proofs (`sign-ins-proofs.ts`, `personal-tokens-proofs.ts`) cover both caps, the uncapped `standing` row and
      the dead-token lookup on both drivers and in the owner pass.
- **B2, `kitFetch` answered a body it had cancelled.** A retried response is now kept unread until a newer outcome
  replaces it, and its body is cancelled then. It is held through the back-off wait because the call may still have to
  answer it, when the cap runs out. Buffering it (`arrayBuffer()`) would free the connection, but it would also drop
  the response's `url` and `redirected`, and it could hang on a body that never ends. Gateway error bodies are small. The call's `finally` cancels the body of a held response that the call
  did not answer, as after an abort during the wait. happy-dom's `Response` reads its own buffer whatever the stream
  says, so the readable-body test is a file of its own under Node's environment (`kit-fetch-body.test.ts`).
- **`sssb package-server` and `.env` files.** Any file named `.env` or `.env.*`, linked or not, is left out wherever it
  is in the tree, packages included. The Lambda's environment is the deployment's, and a dotenv file in a dependency
  is no use to the server either. Next's standalone server loads `.env` files from its directory when it starts, so
  this changes what a packaged server reads. The changeset is Action required (a `minor`, Kind `operator`): a value
  an app kept in a `.env` file moves to the function's environment. The pattern is anchored and has one optional group, so it is linear.
- **The `--out` guard** compares the first path segment with `..` instead of testing a string prefix, so `public/..x`
  is inside `public` and `..dist` beside the app is allowed.
- **The showcase's reference CLI client** trims an origin's trailing slashes with a loop instead of `/\/+$/`, which
  backtracks quadratically on a long run of slashes that does not end the text. Measured: 57 s at 200,000 slashes
  before the fix, milliseconds after. The test is `tests/tooling/showcase-cli-login.test.ts`, since the showcase's
  Vitest project reads only `src/`.
