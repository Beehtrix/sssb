# An un-awaited audit-list check is a lint finding, not a type error, and credentialKind is required

2026-12-19 · `fix/audit-types` · safeinsights/sssb#1012, safeinsights/sssb#1018

Two small gaps the whole-branch review of the wave-2 integration branch found in the audit list's types.

## #1012: the check that returns a promise

- **A signature cannot refuse `!`.** The issue prefers a signature that fails to typecheck when misused. Measured under
  TypeScript 6.0 with `strict`: `if (p)`, `p ? a : b` and `p && a` over a `Promise<boolean>` are TS2801 ("this condition
  will always return true"), and so is a stored promise tested bare (`if (ok)`), but `!p`, `!ok`, a stored promise's
  ternary and a callback's return compile, and `!` accepts any operand type. The page that found the bug wrote `if (!canReadAuditList(user))`, so no return type closes it.
- **A rename was rejected.** `canReadAuditList` has been async since v0.35.0, whose release notes tell adopters to
  `await` it, and a rename would break every adopter that already does, to close a hole the name has nothing to do
  with: a renamed async helper is still a promise under `!`.
- **So a rule, with an id of its own** (`sssb/await-audit-list-check`, the house rule for fences: never a
  `no-restricted-syntax` setting). `@typescript-eslint/no-misused-promises` was not an option: the preset does no
  type-aware linting (`packages/eslint-plugin/src/check-fences.js:30`: typed linting cannot parse `sssb check-fences`'
  virtual probe files) and the rule would
  cover every promise, not this helper. The rule follows the call to its import (a scope lookup: the named import under
  any name, or a namespace import's member) and requires its promise be awaited or returned (or an
  arrow's body), directly or through a `then`/`catch`/`finally` chain or a `Promise.all`/`allSettled`/`race`/`any` of it
  (that chain's own result is judged in its turn, so `!check(u).catch(f)` is a finding), carried through a conditional's
  branches, a logical operator's right side, a sequence's last expression, an optional call and TypeScript wrappers.
- **Its limits are written in the rule.** Outside it: a call through a destructured `import()`, an alias of the helper,
  and what a caller does with a promise it was handed (a `.filter` callback's return). None is a bypass: the route
  still authorizes, and a page that tests a promise shows a screen that then fails. A finding with an easy rewrite: a
  promise stored and awaited later (`const p = check(u); …; await p`, which is flagged: start two checks at once with
  `await Promise.all([…])`), and unusual idioms such as `yield check(u)` or `await Promise.resolve(check(u))`.
- **App preset only, `src/` and `config/`, test files excepted.** A test that forgets the await asserts on a promise and
  fails, and `await expect(check(user)).resolves.toBe(true)` is the idiom a finding would forbid. Workspace packages'
  preset and SSSB's own packages are not given it: outside its definition and tests, only the showcase's two pages call the
  helper, and each awaits it. Seen to fail on `apps/showcase`'s activity page with the `await` taken
  out, and green with it back.

## #1018: `credentialKind` required

- **Required, `string | null`, on `AuditListRow`, `AuditListItem` and `AuditHookRow`.** `AuditEventRow` (the database
  read) already was, and every writer of a real row sets it; the last writer that did not is the static demo's route,
  which now says `null` (its simulated world's audit entries carry no credential kind). The `?? null` that papered over the gap in
  `auditHookRows` and `toAuditListItems` is gone.
- **The cost lands on hand-built rows**: stories, tests, and an adopter's rows seeded for `expectAuditHooksScoped`,
  so the changeset files `minor` with Action `required`. The guide's teams-and-audit topic now says what the field holds
  and that it is never absent.
