---
'@sssb/kit': patch
'@sssb/create': patch
---

### An app with no notification kinds exports no notification copy

**Kind.** scaffold

**Action.** optional

**What changed.** `appNotificationCopy` in `src/app-config/notifications.ts` is required only once the app registers a
notification kind: the framework reads it through the seam, and the build fails an app that registers a kind without
it, naming the export. The generated app registers no kinds, so it no longer has the placeholder function whose
parameters were both `never`. `@sssb/kit/core/notifications` exports its type, `AppNotificationCopy`, and the
`/sssb:new-notification-kind` command writes the function with the first kind.

**To adopt.** In an app with no notification kinds, delete `appNotificationCopy` from
`src/app-config/notifications.ts`, and `NotificationCopy` from its `@sssb/kit/core/notifications` import if nothing else
uses it. An app with kinds changes nothing.

**Now deletable.** An `appNotificationCopy` whose kind and payload are typed `never` and whose body returns one of them.
