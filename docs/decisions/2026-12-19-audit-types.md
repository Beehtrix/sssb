# An un-awaited audit-list check is a lint finding, not a type error, and credentialKind is required

2026-12-19 · `fix/audit-types` · safeinsights/sssb#1012, safeinsights/sssb#1018

Two small gaps the whole-branch review of the wave-2 integration branch found in the audit list's types.

## #1012: the check that returns a promise

- **A signature cannot refuse `!`.** The issue prefers a signature that fails to typecheck when misused. Measured under
  TypeScript 6.0 with `strict`: `if (p)`, `p ? a : b` and `p && a` over a `Promise<boolean>` are TS2801 ("this condition
  will always return true"), but `!p`, a stored promise tested later and a callback's return compile, and `!` accepts
  any operand type. The page that found the bug wrote `if (!canReadAuditList(user))`, so no return type closes it.
- **A rename was rejected.** `canReadAuditList` has been async since v0.35.0, whose release notes tell adopters to
  `await` it, and a rename would break every adopter that already does, to close a hole the name has nothing to do
  with: a renamed async helper is still a promise under `!`.
- **So a rule, with an id of its own** (`sssb/await-audit-list-check`, the house rule for fences: never a
  `no-restricted-syntax` setting). `@typescript-eslint/no-misused-promises` was not an option: the preset does no
  type-aware linting (a parser project per app would break `sssb check-fences`' virtual probe files) and the rule would
  cover every promise, not this helper. The rule follows the call to its import (a scope lookup: the named import under
  any name, or a namespace import's member) and requires the call be awaited, returned (or an arrow's body),
  handed to `Promise.all`/`allSettled`/`race`/`any`, or chained with `then`/`catch`/`finally`.
- **Its limits are written in the rule.** A call through a destructured `import()`, and what a caller does with a
  promise it was handed (a `.filter` callback's return), are outside it. Neither is a bypass: the route still
  authorizes, and a page that tests a promise shows a screen that then fails.
- **App preset only, `src/` and `config/`.** Workspace packages' preset and SSSB's own packages are not given it: none
  calls the helper outside a test that awaits it. Seen to fail on `apps/showcase`'s activity page with the `await` taken
  out, and green with it back.

## #1018: `credentialKind` required

- **Required, `string | null`, on `AuditListRow`, `AuditListItem` and `AuditHookRow`.** `AuditEventRow` (the database
  read) already was, and every writer of a real row sets it; the last writer that did not is the static demo's route,
  which now says `null` (its simulated world records no credential). The `?? null` that papered over the gap in
  `auditHookRows` and `toAuditListItems` is gone.
- **The cost lands on hand-built rows**: stories, tests, and an adopter's rows seeded for `expectAuditHooksScoped`,
  so the changeset files `minor` with Action `required`. The guide's teams-and-audit topic now says what the field holds
  and that it is never absent.
