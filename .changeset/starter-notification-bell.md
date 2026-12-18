---
'@sssb/create': patch
---

### The generated app shows its people the notifications SSSB sends them

**Kind.** scaffold

**Action.** optional

**What changed.** SSSB tells a person when a copy of their data is ready, in-app as well as by email, and the generated
app showed in-app notices nowhere. It now mounts the bell: two one-line routes under `src/app/api/notifications/`, its
frame glue feeding `NotificationBell` with `useNotificationFeed` (a ready copy links to the profile), and
`src/components/app-frame.tsx` rendering `bell`, on the server and in the static demo alike. Its page-frame specs expect
the bell, and its profile spec finds the ready copy's notice in it.

**To adopt.** If your app delivers `in_app` (its `notificationChannels` say so, or it leaves them out):

1. Add `src/app/api/notifications/route.ts`, `export { notificationsGET as GET } from '@sssb/kit/server-lib/notification-handlers'`,
   and `src/app/api/notifications/read/route.ts`, `export { markNotificationsReadPOST as POST } from '@sssb/kit/server-lib/notification-handlers'`.
2. In `src/app/[locale]/(protected)/frame-glue.tsx`, pass the frame a bell:

    ```tsx
    import { usePathname } from 'next/navigation'
    import { NotificationBell, useNotificationFeed } from '@sssb/kit/components/notifications/notification-bell'

    // ... inside the glue component, which has the page's `locale`:
    const feed = useNotificationFeed(usePathname())
    // ...
    bell={<NotificationBell {...feed} hrefFor={(item) => (item.kind === 'personal-data.export-ready' ? `/${locale}/profile` : null)} />}
    ```

3. Render `{bell}` in `src/components/app-frame.tsx`, among the header's controls.
