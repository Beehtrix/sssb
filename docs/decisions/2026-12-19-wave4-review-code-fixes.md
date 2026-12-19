# Wave 4's review, code fixes: a one-time invitee claim, the kit's download route, the changeset gate's own workflow

2026-12-19 · `fix/wave4-review-code` · int-p2-wave4's review

- **An invitation claims an account's tenant once** (safeinsights/sssb#1064's follow-up). The invitation's
  `invitedTenantSlug` stays on the Clerk membership for as long as the membership does, and the claim was read again on
  every session that held none, so a claim an operator took away (Clerk's metadata merge deletes a key set to `null`)
  was written back on the person's next request. `writeTenantClaim` now writes, in the same call, a private metadata
  mark under `sssbTenantClaimedAt:<claim key>`, and `invitedTenants` names nothing for a marked account. A claim the
  account already held beside an invited membership, which SSSB never wrote (an operator's, by hand), is marked the
  next time the person is signed in (`getCurrentUser`; one private-metadata write per such account, only while the
  mark is missing). So for an account SSSB has signed in since it accepted the invitation, a claim is revoked by an
  empty value, by removing the key, or by removing the membership; for one not signed in since, an empty value or
  removing the membership holds, and a removed key is written back once. Only an operator who also removes the mark
  lets an invitation claim the account again, and a marked account invited again is left in no team with one warning
  in the server's log naming its id and the mark's key. No released version wrote `invitedTenantSlug`, so no account
  from before this release carries an invited membership. The mark is keyed by the deployment's claim key
  (`AUTH_TENANT_METADATA_KEY`), as the claim is, so a deployment sharing the instance under another key still claims
  for its own. Private, not public, metadata: nothing in a session token or the browser needs it. The fake has no
  invitation claim (its accounts always hold their tenant), so the auth port's contract row (a claim removed after
  acceptance is not given back) is parity of outcome only; the mark and the hand-written claim are held by the Clerk
  adapter's own tests.
- **The simulated download route is the kit's handler**, `simulatedDownloadGET`
  (`@sssb/kit/server-lib/simulated-storage-handlers`), which an app re-exports at `src/app/api/storage/[...key]/route.ts`.
  The framework exemption for that path held for any handler opening with the simulated-mode 404, so an app's copy
  that skipped the signed-link check passed the authorization scan. Of the two ways out, pinning the gate to
  `refuseUnsignedDownload` (published) or making the route the kit's handler, the second was taken: the gate is now a
  `calls` gate pinned to `serveSimulatedDownload` in the kit's unpublished `src/server-lib/simulated-download.ts`, as
  the command-line login's trade is pinned (safeinsights/sssb#1013), so the only route that passes is the handler
  re-exported, and the 404, the link check and the attachment headers cannot be dropped by a copy. A gate pinned to
  the published helper would have proved the call is reached, not that its answer is used, nor the 404.
- **`changeset-required` is a workflow of its own, `.github/workflows/changeset.yml`, started by `pull_request`
  alone.** In `checks.yml`, which pushes to `main` and the integration branches also start, the job's
  `if: github.event_name == 'pull_request'` left a skipped check of the same name on every pushed commit, so every
  `int-*` tip carried a skipped `changeset-required` beside its pull request's real one, and GitHub can count a skipped
  required check as satisfied. A check is named after its job, never its workflow, so the rulesets' required
  `changeset-required` (GitHub Actions) is met by the new workflow unchanged; no setting changed.
  `tests/tooling/app-checks-workflow.test.ts` fails a workflow a push starts that reports the name, and
  `docs/ci-checks.md` maps the new workflow.
- **The starter's three copy-of-data specs already follow the declared storage** (`tests/e2e/profile.spec.ts`,
  `tests/e2e/second-factor-required.spec.ts`, `tests/demo-static/page-frame.spec.ts`, rewritten in #1071); what was
  missing is the note for an app generated before it, whose copies fail once it exports `ports`. Seen red: 0.36.0's
  versions of the three, run against this starter, fail (two e2e tests and one static-demo test), and this release's
  pass. A `scaffold` changeset for `@sssb/create` names them; the remove-items patches touch none of them.
- **Stale text corrected:** the generated cutover checklist names `config/ports.ts` beside `config/params.ts` (the port
  rows moved there in #1071); `OrgTenant`'s comment no longer says every adapter ignores the tenant (Clerk's invitation
  carries it); and the personal-data transition's comment says `updated_at` is `family.currentTime()`, which is the
  world clock in a simulated world.
