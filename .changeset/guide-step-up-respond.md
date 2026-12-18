---
'@sssb/kit': patch
---

### The guide no longer tells an app to map the step-up error in `respond.ts`

**Kind.** none

**Action.** none

**What changed.** The app guide's second-factor section said to answer `SecondFactorStepUpError` in
`src/app/api/respond.ts` "before the `ForbiddenError` line". The generated `respond.ts` has no such line: it delegates
to the kit's `mapPortError`, which already answers that error with 403 `{ error: 'second-factor-step-up',
maxAgeMinutes, enrol }` (and, since this release, `signInAgain`). The guide now says so, and that an app maps only
errors of its own, in `mapPortErrors`. Run `pnpm exec sssb guide` after upgrading to refresh your copy. An app that
followed the old text has a step to take: the entry on a step-up refusing a session older than its second factor says
which.

**Now deletable.** A hand-written `SecondFactorStepUpError` (or `SecondFactorRequiredError`) branch in an app's
`respond.ts` that repeats what `mapPortError` already answers.
