---
'@sssb/create': patch
---

### `/sssb:new-notification-kind` names the label the preferences grid shows

**Kind.** none

**Action.** none

**What changed.** The command said a new kind appears in notification preferences with no extra wiring. The grid
labels each kind with the app catalog's `appNotifications.kind<Name>` (`ticket.assigned` is `kindTicketAssigned`),
so a kind added by the command alone showed that key. The command now says to add the label to both catalogs.
