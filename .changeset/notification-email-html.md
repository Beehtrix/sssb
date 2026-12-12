---
'@sssb/kit': minor
---

### An app's own HTML for notification emails (`notificationEmailHtml`)

**Kind.** seam

**Action.** optional

**What changed.** The notifications seam may export `notificationEmailHtml`, a pure function that returns the HTML of
every notification email (SSSB's kinds included), on the server and in the static demo alike. SSSB hands it the kind,
the locale (one of SSSB's) and the copy already translated and HTML-escaped, with the link checked to be an absolute
`http:` or `https:` URL; SSSB keeps the plain-text part. An app without the export sends exactly what it sent before.
Invitations and the digest keep SSSB's templates. A template that throws, or returns anything but a non-empty string (a
promise included), sends SSSB's template instead and logs a warning on the server.

**To adopt.** In `src/app-config/notifications.ts`:

```ts
import type { NotificationEmailHtml } from '@sssb/kit/core/notifications'

export const notificationEmailHtml: NotificationEmailHtml = ({ locale, labels, action }) =>
    `<!DOCTYPE html><html lang="${locale}"><body>` +
    `<h2>${labels.heading}</h2><p>${labels.body}</p>` +
    (action ? `<p><a href="${action.href}">${action.label}</a></p>` : '') +
    `<p>${labels.footer}</p></body></html>`
```

Interpolate the labels and the link as they are: they arrive escaped, so escaping them again shows `&amp;` to the
reader. Never put anything else a person typed into the markup. Keep the function pure (no React, no DOM, no I/O):
the seam is bundled for the browser too.

**Now deletable.** A fork or patch of SSSB's notification email template, or a wrapper around the email port that
rewrites a notification's HTML before it is sent.
