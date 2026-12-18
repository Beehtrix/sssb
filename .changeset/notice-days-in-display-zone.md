---
'@sssb/kit': patch
---

### SSSB's notices name their days in the reader's display zone

**Kind.** seam

**Action.** optional

**What changed.** A held erasure's notice and a ready copy's notice named their day as the UTC day, so west of UTC
they could name the day after the one the personal-data screens show. Their payloads now carry the instant
(`holdUntil`, `expiresAt`: an ISO 8601 string in UTC, where they held `YYYY-MM-DD`), and the copy names its day in the
reader's display zone with the zone's short name ("Dec 4, 2026 CST"): the bell in the zone its page resolved, an email
or SMS in the recipient's team's zone, else the deployment's (`DISPLAY_TIME_ZONE`); with none set, the UTC day as
before. A notice stored before the upgrade still shows the day it carries. `notificationCopy`
(`@sssb/kit/core/notifications`) takes an optional third argument, `{ locale, timeZone }`, and the fan-out's
`NotifyDeps` an optional `resolveTimeZone`, beside `resolveLocale`.

**To adopt.** Code of your own that reads a `personal-data.erasure-held` notice's `holdUntil` or a
`personal-data.export-ready` notice's `expiresAt` reads an ISO 8601 instant from now on, and a `YYYY-MM-DD` day from a
notice stored before the upgrade: accept both.
