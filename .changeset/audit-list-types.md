---
'@sssb/kit': minor
'@sssb/eslint-plugin': minor
---

### An un-awaited `canReadAuditList(user)` fails lint, and `credentialKind` is required on the audit list's rows

**Kind.** seam

**Action.** required

**What changed.** `canReadAuditList(user)` (`@sssb/kit/server-lib/audit-list`) answers with a promise, which is always
truthy, so a page written `if (!canReadAuditList(user)) redirect(…)` compiled and never redirected. TypeScript flags
a promise tested bare, never under `!`, so the app preset now carries `sssb/await-audit-list-check` (in an app's
`src/` and `config/`, tests excepted; the preset for a workspace's own packages does not), which fails a call whose
promise is not awaited or returned, directly or through a `then`/`catch`/`finally` chain or a `Promise.all`,
`Promise.allSettled`, `Promise.race` or `Promise.any` of it. And
`credentialKind` (`string | null`, `null` where the writer recorded none) is now required, not optional, on
`AuditListRow`, `AuditListItem` and `AuditHookRow` (`@sssb/kit/core/audit-list`): SSSB always set it, so only a row you
build by hand is affected.

**To adopt.** Run `pnpm lint` and `pnpm typecheck`. Write `await canReadAuditList(user)` where the rule reports a call.
Where `tsc` reports a missing `credentialKind`, add `credentialKind: null` to the row you build by hand (a story, or the
rows a test seeds for `expectAuditHooksScoped` from `@sssb/kit/testing`). Rows the list and your hooks receive need no change.

**Now deletable.** A hand-written lint rule or review habit that checks `canReadAuditList` is awaited; a `?? null`
after reading `row.credentialKind`.
