---
description: Add a notification kind (producer + copy) registered through the app-config seam
argument-hint: <entity.event, and who should hear about it>
---

Add a notification kind for: $ARGUMENTS

**The app** is the directory the workspace root `package.json` lists in `sssb.apps` (with more than one, the one
the request names, or ask). Paths below are relative to that directory; run `pnpm` scripts from the workspace root.
SSSB's reference app is cited by URL, where `<ref>` is the commit your project's Claude Code settings pin the `sssb`
marketplace to (in SSSB's own repository, read its local showcase app instead).

The notifications machinery (fan-out, prefs, the bell component) is the framework's; kinds are vocabulary you
register:

1. **Register** in `src/app-config/notifications.ts`: add the kind to `appNotificationKinds` (`<entity>.<event>`
   naming), its payload shape to `AppNotificationPayloadMap` (small + jsonb-serializable), and its copy to
   `appNotificationCopy` (composed from payload fields; an app with no kinds yet has no such export, so write it,
   typed `AppNotificationCopy` from `@sssb/kit/core/notifications`, with a `switch` over the kind: the build requires
   it once a kind is registered). The keys it returns resolve in the APP catalog's
   `appNotifications` namespace (`notificationCopy` stamps the namespace, so app copy never goes near SSSB's
   catalog). Add the keys to BOTH `messages/en.json` and `messages/es.json`, and list the namespace in
   `APP_NAMESPACES` (`src/app-config/messages.ts`) if it is not there yet. The conformance suite's
   `notification-copy` check fails a kind whose copy names a key a locale lacks, for each channel the app delivers on:
   it calls the copy with a stand-in payload, so name the keys without reading the payload, and test any branch on
   its values you keep.
2. **Produce** it at the mutation choke point that causes it: call the framework's notify helper
   (`@sssb/kit/server-lib/notify`) after your route's write commits, handing it the server's notify dependencies,
   `await makeNotifyDeps()` (`@sssb/kit/server-lib/notify-deps`). Pick the recipient shape deliberately:
   `notifyAdmins` for a team's managers, `notifyMember` for one named person (a person the request named, an assignee,
   checked first as the guide's `authorization` topic says: a member of the team with standing; exclude the actor, so acting on
   yourself is silent). The reference app produces
   `ticket.assigned` with `notifyMember` in `applyTicketChanges`
   (`https://github.com/safeinsights/sssb/blob/<ref>/apps/showcase/src/domain/ticket-changes.ts`), which its ticket
   route (`https://github.com/safeinsights/sssb/blob/<ref>/apps/showcase/src/app/api/tickets/[id]/route.ts`) calls.
3. **Prefs need one label**: every registered kind appears in notification preferences (`NOTIFICATION_KINDS`
   composes framework ∪ app) wherever the app shows preferences. The grid labels its row with the app catalog's
   `appNotifications.kind<Name>`, the kind in PascalCase (`ticket.assigned` is `kindTicketAssigned`): add it to both
   catalogs too. The `notification-copy` check fails a kind without it.
4. **Test**: assert produce → fan-out (the reference app's
   `https://github.com/safeinsights/sssb/blob/<ref>/apps/showcase/src/app-config/notifications.test.ts`). That test
   is the server's proof. On `pnpm dev` the generated app's bell shows the kind's in-app notice: its frame glue
   (`src/app/[locale]/(protected)/frame-glue.tsx`) reads the feed from `src/app/api/notifications/` (SSSB's handlers)
   and passes `bell` to `src/components/app-frame.tsx`. If the kind's notice leads somewhere, add its page to the
   glue's `notificationHref`. The generated app has no preferences on its profile screen: to offer them, add the
   reference app's route,
   `https://github.com/safeinsights/sssb/blob/<ref>/apps/showcase/src/app/api/notification-prefs/route.ts`.
   The static demo already hands your frame a bell and shows the profile screen's preferences: if the demo world
   produces the kind, mirror it in `src/demo-static/app.tsx` with `world.notifyMemberOf` or `world.notifyAdminsOf`
   and check it there. A kind whose copy has an `actionKey` (the email's button) takes its link as the twins' last
   argument, `{ actionUrl }`, the absolute URL your server's call passes (pass `undefined` for an argument before it you
   do not use); the demo's Mail tab draws that link but cannot follow it. Finish with `pnpm verify`.
