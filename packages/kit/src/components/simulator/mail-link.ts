import { sameOriginPath } from '../../core/same-origin-path'

/** What the Simulator does with a link in a caught email: follow `path`, or say why not. */
export type MailLinkTarget = { path: string } | { refused: 'origin'; origin: string } | { refused: 'unusable' }

/**
 * Same origin only (design invariant), and never silently. A path is followed; so is an absolute URL on this origin,
 * since a real email (the invite accept link) carries one. Both go through `sameOriginPath`, which refuses what a
 * browser would read as another origin (`/\host`, a tab inside), so a prefix check is not the gate. A
 * protocol-relative `//host` link is resolved against this page and judged by its host like any absolute URL; one
 * with no origin at all (`mailto:`) is unusable here.
 */
export function mailLinkTarget(href: string, pageHref: string): MailLinkTarget {
    const path = sameOriginPath(href)
    if (path) return { path }
    let url: URL
    try {
        url = href.startsWith('//') ? new URL(href, pageHref) : new URL(href)
    } catch {
        return { refused: 'unusable' }
    }
    const origin = new URL(pageHref).origin
    const local = url.origin === origin ? sameOriginPath(url.pathname + url.search + url.hash) : null
    if (local) return { path: local }
    if (url.origin === origin || url.origin === 'null') return { refused: 'unusable' }
    return { refused: 'origin', origin: url.origin }
}

/**
 * The reading-pane iframe is sandboxed with ONLY allow-scripts (opaque origin, no top-navigation),
 * so the email can't navigate anything itself. This bridge script, put before the message in the srcDoc (so no markup
 * of the message, an unclosed tag or comment, can swallow it or its nonce),
 * intercepts anchor clicks inside the message and postMessages the href to the parent — which
 * routes it through the caller's onOpenLink, the SAME policy gate the extracted link rows use.
 * That makes the email's own buttons/links actually work without widening what they're allowed
 * to do. Caught mail is app-composed (the fake adapter stores our own sends), so running its
 * scripts in an opaque origin is an acceptable dev-tool tradeoff. A `srcdoc` frame inherits the page's
 * Content-Security-Policy, so where the app's policy allows scripts by nonce the bridge carries the page's nonce
 * (`useScriptNonce`), checked to be one before it is written into the markup.
 */
export function bridgeScript(nonce: string | undefined): string {
    const attribute = nonce && /^[A-Za-z0-9+/_-]+={0,2}$/.test(nonce) ? ` nonce="${nonce}"` : ''
    return (
        `<script${attribute}>document.addEventListener("click",function(e){` +
        'var t=e.target;var a=t&&t.closest?t.closest("a[href]"):null;if(!a)return;' +
        'e.preventDefault();parent.postMessage({type:"app-mail-link",href:a.getAttribute("href")},"*")' +
        '})</script>'
    )
}
