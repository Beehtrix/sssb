# The 0.37 release notes file what breaks an upgrading app as required, and the guide gets its email rule back

2026-12-19 · `fix/wave4-review-notes` · int-p2-wave4's review

The whole-branch review of int-p2-wave4 found most of the release notes' errors in the Action line: entries filed
optional or none where an app that upgrades and does nothing breaks. It also found a guide rule deleted by accident while
its feature still ships. None of the changesets had been released, so they were corrected in place.

- **The guide's `notificationEmailHtml` rule is back** in the `notifications` topic, as 0.36.0 had it: copy handed
  already escaped and interpolated as it is, a pure template (no React, DOM, I/O or `async`, since the seam is bundled
  for the browser), SSSB's template on a throw or a blank answer, and `actionUrl` absolute `http:` or `https:` without
  credentials. The bullet went in a rewrite of the SMS bullet that replaced it whole; no decision removed it. Every
  clause was checked against `core/notifications.ts`, `server-lib/notify.ts` and the static demo's twins at the branch
  head. It sits in the topic, so the core's budget is untouched, and `docs/adopting-reference.md` now points at the topic
  instead of a "UI" section the guide no longer has.
- **Action required, and a minor, where doing nothing breaks.** `pglite-int8-as-pg` (a count read as a number now fails
  in dev and in unit tests; To adopt says `Number(...)` and the string type), `simulated-reverification` (a spec that
  sets up an authenticator more than 10 minutes after its sign-in fails; the step is Fill AND `confirm-identity-submit`,
  since `demo-fill-password` only fills `confirm-identity-password`). The int8 entry moved from Kind `none` to `seam`,
  since Kind `none` takes Action `none`. `simulated-download-links-signed` stays Action none: what an app's own copy of
  the download route must do is the code branch's entry on the route becoming the kit's re-exported handler, which it
  now points to rather than telling an app to call `refuseUnsignedDownload` itself.
- **Named, not hinted.** The declared-ports entry names the three generated specs that fail under storage `none` and
  points at the code branch's scaffold entry for them by its title, without repeating its steps; it no longer offers
  `AbsentPortError` as a class, which has no `exports` key, only as the error's `name`. The demo fill's app kinds entry
  says where the kinds go (a `'use client'` glue the locale layout loads with `import()` in place of `SimulatorHost`,
  since the generated app has no glue and a server layout cannot pass functions) and puts the required check in its
  title. `handler-cannot-invite` says that `sendOrgInvite`, or the imported `auth` port, from a handler still works in
  dev under a multi tenancy and still fails deployed.
- **Revoking a tenant claim** follows the code branch's mark: the auth port writes the claim and
  `sssbTenantClaimedAt:<claim key>` in the account's private metadata in one call, and never claims a marked account
  from an invitation again. So a claim it wrote is revoked by writing `''`, deleting the key (Clerk's merge deletes a key
  set `null`), or removing the membership, and only removing the mark too lets an invitation claim again. A claim
  without the mark (one written by hand, the only kind before this release) is revoked by `''` or by removing the
  membership: with neither key nor mark, an invitation that carried a tenant to the membership claims the account. The
  changeset and the `auth-tenancy` row say so, and the changeset says the step lives in SSSB's checklist (a generated
  workspace's names rows only).
- **The clock.** The guide's clock bullet and the "where simulated mode differs" table now list what stays on real
  time on the server's own clock (download links, upload targets, the session cookie, the session's factor stamps), and
  the bullet keeps the changeset's qualifier: an expiry handed to `issuePersonalToken` is judged on the world clock, one
  the app's own SQL judges with `now()` is not. `sim-clock-expiries` states this as behaviour under Action none.
- **Smaller corrections.** `acceptInvite`'s third argument is `SecondFactorProof`, and `acceptInvitePOST` names its
  subpath; the demo fill's entry describes the stand-in panel it now is, and notes that the generated app's static
  demo grew by about 17.9 KB this release (1,021,406 to 1,039,268 bytes, measured by the review) under an unchanged
  1,070,000 budget; `sim-audit-retention` names `@sssb/create`, whose template it changes; the guide says the Simulator's tab is Messages, and no longer says agreements
  are recorded at accept for an account of another tenant; the SMS recipe says its secret-name parameters are for the
  deployment and read by nothing in the app.
- **The fast-path record's skipped `changeset-required`** is corrected in its own file,
  `2026-12-19-int-pr-fast-path-skipped-changeset-check.md`.

The download route's guide bullet and its `docs/adopting-reference.md` line are the code branch's, which lands first;
this branch leaves them as it wrote them. Read together, the notes and the code say the same.
