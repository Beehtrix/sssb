---
'@sssb/kit': minor
'@sssb/create': minor
---

### The conformance suite checks each notification kind's label and copy in every locale

**Kind.** seam

**Action.** required

**What changed.** A new conformance check, `notification-copy`, fails an app whose catalog lacks, in any locale, the
preferences label of a notification kind it registers (`appNotifications.kind<Name>`, the kind in PascalCase:
`ticket.assigned` is `kindTicketAssigned`) or a key that kind's `appNotificationCopy` returns for a channel the app
delivers on (`titleKey` and `bodyKey` for the bell and email, `subjectKey` and `actionKey`, where it has one, for email,
`smsKey` for SMS). Until now the preferences grid showed the raw key, and the
bell, the email and the SMS a missing message, with every check passing. The check reads the copy's keys by calling
`appNotificationCopy` with a stand-in payload whose every field reads as the text `sample` and is strictly equal to
no string or number. `kindLabelKey` and `kindLabelPath` (`@sssb/kit/core/notifications`) derive the label's key as the grid does.
The plugin's `/sssb:new-notification-kind` names the requirement.

**To adopt.** Run your unit tests. If `[sssb:notification-copy]` fails, add each key it names to the
`appNotifications` namespace of every catalog it names (`messages/en.json`, `messages/es.json`). If your copy function
throws for the stand-in payload, or picks or builds its keys from the payload's values, make it name its keys without
reading the payload, and keep a test of your own for any branch the stand-in does not take; or leave the check out with
`optOut: { 'notification-copy': '<why>' }` in `src/sssb.conformance.test.ts`.
