---
'@sssb/kit': patch
---

### The notification bell's routes are kit handlers, and its feed a kit hook

**Kind.** seam

**Action.** optional

**What changed.** `@sssb/kit/server-lib/notification-handlers` exports the bell's two route handlers, each mounted with
one line: `notificationsGET` (the signed-in person's newest notifications and their unread count) and
`markNotificationsReadPOST` (marks them read, all or the ids listed). Each authorizes the self-only `Notification`
subject and reads only the session person's rows. `useNotificationFeed` (`@sssb/kit/components/notifications/notification-bell`)
reads the feed on mount, every 30 seconds and when its argument changes, and marks the person's notices read when the
bell opens (the listed ones by id while the list holds every unread one, else all), dropping a read answered late:
`<NotificationBell {...useNotificationFeed(usePathname())} hrefFor={…} />`.

**To adopt.** Replace your own notifications routes with
`export { notificationsGET as GET } from '@sssb/kit/server-lib/notification-handlers'` in
`src/app/api/notifications/route.ts` and `export { markNotificationsReadPOST as POST } from '@sssb/kit/server-lib/notification-handlers'`
in `src/app/api/notifications/read/route.ts`, and your frame glue's polling with `useNotificationFeed`.

**Now deletable.** Hand-written notifications routes (a feed `GET` and a mark-read `POST` over
`getNotificationsForRecipient` and `markNotificationsRead`), and a frame glue's `fetch('/api/notifications')` polling
with its interval and mark-all-on-open.
