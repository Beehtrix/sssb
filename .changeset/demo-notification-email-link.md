---
'@sssb/kit': patch
---

### The static demo's notification email can carry its kind's one link

**Kind.** seam

**Action.** optional

**What changed.** A notification kind whose copy has an `actionKey` (the email's one button) now gets its link in the
static demo, as it does on the server. `notificationEmailAction` in `@sssb/kit/core/notifications` builds it for both
senders, so the template you register as `notificationEmailHtml` is handed the same `action` in the demo and in the
real send. The link is the absolute `http:` or `https:` URL its caller passes, escaped for you; anything else is no
link. The demo's own hand-built email draws the same button, as SSSB's real template does. On the server, SSSB's own
template now also draws no link for a URL that is not an absolute `http:` or `https:` one (it used to draw whatever it
was given).

**To adopt.** Nothing, unless your template draws a link and you want it in the demo. The static demo's notification
twins, `world.notifyMemberOf` and `world.notifyAdminsOf`, take an optional last argument, `{ actionUrl }`: the absolute
URL the real send's caller passes as `actionUrl`. The demo has no public origin of its own, so build the URL where you
call the twin, from your demo's own origin. A call without it sends the email without a link, as before. SSSB's own
kinds keep no link in the demo.
