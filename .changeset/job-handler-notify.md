---
'@sssb/kit': patch
'@sssb/create': patch
---

### A job handler notifies through `ctx.notify`

**Kind.** seam

**Action.** optional

**What changed.** A job's context carries `notify` (`JobNotifier`, `@sssb/kit/ports/jobs`): SSSB's `notifyMember` and
`notifyAdmins` bound to the deps the runner built, set by every SSSB runner. A handler that imported
`@sssb/kit/server-lib/notify` itself crashed at boot on a module cycle (the notification module read the jobs seam as
it loaded, while the seam was still loading the handler), and that module does not belong in the jobs seam, which the
static demo bundles. The notification module now reads the seam only when a job ends. `NotifyMemberInput` and
`NotifyAdminsInput` are exported from `@sssb/kit/server-lib/notify`. The `/sssb:new-job` command shows a handler that
notifies.

**To adopt.** In a handler that notifies, call `await ctx.notify?.member({ members, tenantId: ctx.tenantId, orgId, recipientUserId, kind, payload })`
(or `.admins`, without `recipientUserId`), with `members` from `ctx.auth.listMembers(orgSlug)`. Under the
`codebuild` jobs runner your build harness builds the handler's context: set `notify` there, over `makeNotifyDeps()`
(`@sssb/kit/server-lib/notify-deps`) with `notifyMember` and `notifyAdmins`, or the handler tells nobody.

**Now deletable.** A handler's `await import('@sssb/kit/server-lib/notify')` and the `NotifyDeps` it built by hand to
avoid the boot crash.
