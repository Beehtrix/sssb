import { emailBrand } from '../email/brand'

/**
 * Hand-built twins of the react-email templates in ../email/templates. Rendering the REAL templates
 * in-browser was tried and reverted: @react-email/render (react-dom/server) added ~560 kB to the
 * single-file demo, blowing its size budget (see docs/decision-log.md). The STRINGS still come from
 * the same `email` messages namespace, so the copy can't drift even though the markup can — which is
 * why every builder here takes its labels pre-resolved rather than reaching for a translator.
 */

/** react-email escapes interpolations for the real template; the hand-built twin must too — the
 *  inviter's display name is user-editable and lands in the email body. */
function escapeHtml(value: string): string {
    return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/**
 * The one button both emails draw, centred in its own paragraph, in the deployment's theme as the server's templates
 * draw it (`emailBrand`, ../email/brand.ts; safeinsights/sssb#119). `href` is escaped here, so a caller passes it raw.
 */
function buttonHtml(href: string, label: string): string {
    const brand = emailBrand()
    return (
        `<p style="text-align:center;margin:24px 0"><a href="${escapeHtml(href)}" ` +
        `style="background-color:${escapeHtml(brand.fill)};color:${escapeHtml(brand.text)};` +
        `border-radius:${escapeHtml(brand.radius)};padding:12px 24px;` +
        `text-decoration:none;display:inline-block">${escapeHtml(label)}</a></p>`
    )
}

/**
 * Twin of the server's notification email (../server-lib/notify.ts): a heading, a body line, for a kind whose email links
 * somewhere its one button (safeinsights/sssb#671), and the footer. The values are already-translated copy, and that copy
 * interpolates what people typed (an invited address, an app's subject line), so each is escaped. `action` is what
 * `notificationEmailAction` (../core/notifications.ts) builds for the server's send too; a link whose `href` is not an
 * absolute http(s) URL is not drawn, whoever passes it. An app that registers `notificationEmailHtml` (the notifications
 * seam) sends its own HTML instead, here and on the server (`appNotificationEmailHtml`, ../core/notifications.ts).
 */
export function buildNotificationEmailHtml(
    labels: { title: string; body: string; footer: string },
    action?: { href: string; label: string },
): string {
    const link = action && /^https?:\/\//i.test(action.href) ? buttonHtml(action.href, action.label) : ''
    return `<h2>${escapeHtml(labels.title)}</h2><p>${escapeHtml(labels.body)}</p>${link}<p>${escapeHtml(labels.footer)}</p>`
}

/** Twin of ../email/templates/invite-email.tsx. */
export function buildInviteEmailHtml(
    labels: { heading: string; body: string; button: string; linkFallback: string },
    acceptUrl: string,
): string {
    const safeUrl = escapeHtml(acceptUrl)
    return (
        `<body style="background-color:#f4f4f5;font-family:sans-serif">` +
        `<div style="background-color:#ffffff;border-radius:8px;margin:40px auto;padding:24px;max-width:480px">` +
        `<h2>${escapeHtml(labels.heading)}</h2><p>${escapeHtml(labels.body)}</p>` +
        buttonHtml(acceptUrl, labels.button) +
        `<p style="font-size:12px;color:#666666">${escapeHtml(labels.linkFallback)} ${safeUrl}</p>` +
        `</div></body>`
    )
}

/** Twin of ../email/templates/digest-email.tsx. */
export function buildDigestEmailHtml(
    labels: {
        heading: string
        intro: string
        countLine: string
        recentHeading: string
        emptyLine: string
        footer: string
    },
    recentTitles: string[],
): string {
    const list =
        recentTitles.length > 0
            ? `<p style="font-weight:600;margin-bottom:4px">${escapeHtml(labels.recentHeading)}</p>` +
              recentTitles.map((title) => `<p style="margin:2px 0;color:#333333">• ${escapeHtml(title)}</p>`).join('')
            : `<p style="color:#666666">${escapeHtml(labels.emptyLine)}</p>`
    return (
        `<body style="background-color:#f4f4f5;font-family:sans-serif">` +
        `<div style="background-color:#ffffff;border-radius:8px;margin:40px auto;padding:24px;max-width:480px">` +
        `<h2>${escapeHtml(labels.heading)}</h2><p>${escapeHtml(labels.intro)}</p>` +
        `<p style="font-weight:600">${escapeHtml(labels.countLine)}</p>${list}` +
        `<p style="font-size:12px;color:#666666;margin-top:16px">${escapeHtml(labels.footer)}</p>` +
        `</div></body>`
    )
}
