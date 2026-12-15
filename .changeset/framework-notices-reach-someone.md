---
'@sssb/kit': minor
---

### Erasure notices that must reach someone go out in-app, and an approval names its operator

**Kind.** seam

**Action.** required

**What changed.** The held-erasure notice (`personal-data.erasure-held`) and the operators' stuck-erasure alarm
(`personal-data.erasure-stuck`) are delivered in-app whatever the notifications seam's `notificationChannels` says, so
one seam line can no longer stop a held erasure being announced or a stuck one reaching an operator. The fan-out no
longer swallows a failed in-app write: `notifyMember` answers `false` when a notice due to the member could not be
delivered (its in-app row could not be written), and `notifyAdmins` counts only the admins reached. A held erasure is
then not marked announced, and the run announces it later. Email to a member with no address is not due, so it never
makes either answer `false`. A stuck
report that reached some operators before another's notice failed tells only the rest on the next run. An operator's
approval of a person's own erasure request, or start of one the person asked for, now records
`personal-data.erasure-approved`, naming the operator, in the transaction that moves the request to `held`.

**To adopt.** SSSB now owns the audit verb `personal-data.erasure-approved`: if your app's `AppAuditAction` names it,
rename yours. A route of yours that stores a person's notification preferences answers 400 for a kind nobody may turn
off:

```ts
import { isMandatoryNotificationKind } from '@sssb/kit/core/notifications'

if (!isNotificationKind(kind) || isMandatoryNotificationKind(kind) /* ... */) {
    return Response.json({ error: 'invalid-pref' }, { status: 400 })
}
```

Code of yours that treats `notifyMember`'s `true` as "notified" now gets `false` for a notice nobody got; nothing else
changes for a kind of your own. If your app announces held erasures or has operators, render `NotificationBell` as your
frame's `bell`: the in-app notices arrive there.

**Now deletable.** A check, in your tests or your own tooling, that `notificationChannels` keeps `in_app` while held
erasures are announced.
