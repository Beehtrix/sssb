'use client'

import { Stack, Text } from '@mantine/core'
import { useLocale, useTranslations } from 'next-intl'
import { useEffect, useMemo, useRef, useState } from 'react'
import { formatWhen } from '../../components/simulator/format-when'
import type { MailItem } from '../../components/simulator/mail-app'
import { useDisplayTimeZone } from '../../components/time-zone'
import { tourToken } from './tokens'
import { Field, type OutsideView, STAGE_Z, TourDialog } from './tour-stage'

/**
 * The email card (`showEmail`): the email the world sent, as the world has it, over the blurred app, and drawn as a
 * mail client would: who it is from and to, its subject and, unless the action drops them, when it was sent and the
 * "simulated" banner. It has no button (safeinsights/sssb#664): the tour bar's Next moves on from it.
 *
 * Every string beside the email itself arrives resolved in the card view (`StageCardView`, ./tour-stage.tsx): `to` and
 * `from` as `Name <address>` (`from` is the host's `mailFrom`, null when it has none, which leaves the From line out),
 * `show` for the two extras, and `outside` for the frame an email wears because it happens outside the product
 * (./outside-frame.tsx, safeinsights/sssb#677): the card IS that frame, its badge the label and its place ("Email") the
 * heading. With `outside` null the card wears the tour's plain frame, headed "Email" all the same. The body is the caught
 * email itself, in a frame that runs none of its scripts and takes no pointer or focus, so the card can be read and never
 * used; it fills the card's panel, and grows to the whole of a longer body, so the panel's own scroll reaches its end
 * (safeinsights/sssb#761). A body laid out wider than the panel is scaled down to the panel's width.
 */
/**
 * The email's words, for a reader: its frame is inert while a tour runs, which takes the body out of reach of assistive
 * technology too. Parsed into a document that is never shown and runs nothing; only its text is kept.
 */
export function emailText(html: string): string {
    try {
        const parsed = new DOMParser().parseFromString(html, 'text/html')
        const hidden = 'script, style, template, noscript, [hidden], [style*="display:none"], [style*="display: none"]'
        for (const node of parsed.body.querySelectorAll(hidden)) node.remove()
        // Blocks keep apart in the text as they do on screen: minified mail has no space between its tags.
        for (const node of parsed.body.querySelectorAll('p, div, br, li, tr, td, th, h1, h2, h3, h4, h5, h6, table'))
            node.after(' ')
        return (parsed.body.textContent ?? '').replace(/\s+/g, ' ').trim()
    } catch {
        return ''
    }
}

/**
 * The message the email's frame sends its card: how big the body is laid out (`width`, `height`) in a frame `client`
 * pixels wide. The frame is sandboxed to an opaque origin (the email is untrusted), so the card cannot read its document:
 * the frame says, from a script of the card's own, the only one its policy lets run.
 */
const SIZE_MESSAGE = 'sssbTourEmailSize'
/** The largest size a frame's report is taken at: past it the body is a page no card shows whole anyway. */
const MAX_SIDE = 20_000

/** A nonce no email can know in advance: the only script the frame's policy runs is the one that carries it. */
function newNonce(): string {
    const bytes = new Uint8Array(16)
    crypto.getRandomValues(bytes)
    return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

/**
 * The frame's document: the email, with a policy that runs no script but the card's (so the email's own run no more than
 * under the empty sandbox it had), and that script, which reports the body's size now, once it loads and whenever it
 * changes (an image arriving, the frame resized). The policy goes after a doctype, which must stay first: an email laid
 * out in standards mode would otherwise be laid out in quirks mode. The height is the body's own, not the frame's
 * viewport, so a frame taller than its body does not hold the card at that height.
 */
export function emailFrameDocument(html: string, nonce: string): string {
    const policy = `<meta http-equiv="Content-Security-Policy" content="script-src 'nonce-${nonce}'">`
    const report = [
        `<script nonce="${nonce}">(function () {`,
        'var root = document.documentElement;',
        'function report() {',
        'var body = document.body;',
        'var height = Math.max(root.getBoundingClientRect().height, body ? body.scrollHeight : 0);',
        `parent.postMessage({ ${SIZE_MESSAGE}: { width: root.scrollWidth, client: root.clientWidth, height: Math.ceil(height) } }, '*');`,
        '}',
        'report();',
        "addEventListener('load', report);",
        "if (typeof ResizeObserver === 'function') new ResizeObserver(report).observe(root);",
        '})()</script>',
    ].join('')
    const doctype = /^\s*<!doctype[^>]*>/i.exec(html)
    const head = doctype ? doctype[0] : ''
    return `${head}${policy}${html.slice(head.length)}${report}`
}

/** A size the frame reported, read defensively: anything else on the channel is ignored. */
function readSize(data: unknown): { width: number; client: number; height: number } | null {
    if (typeof data !== 'object' || data === null) return null
    const size = (data as Record<string, unknown>)[SIZE_MESSAGE]
    if (typeof size !== 'object' || size === null) return null
    const { width, client, height } = size as Record<string, unknown>
    const fine = (value: unknown): value is number =>
        typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= MAX_SIDE
    return fine(width) && fine(client) && fine(height) ? { width, client, height } : null
}

/**
 * How the body's frame sits in the panel, from what the frame reports (`emailFrameDocument`): as wide as the body is laid
 * out (`layoutWidth`, null for the panel's width) and scaled down to the panel (`scale`), and at least as tall as the body
 * at that scale (`height`, null until the frame has said). Without a report (a host whose own policy refuses the frame's
 * script) the frame keeps its plain fill.
 */
function useEmailFit(html: string) {
    const frameRef = useRef<HTMLIFrameElement>(null)
    const boxRef = useRef<HTMLDivElement>(null)
    const [room, setRoom] = useState(0)
    const [layoutWidth, setLayoutWidth] = useState<number | null>(null)
    const [bodyHeight, setBodyHeight] = useState<number | null>(null)
    // A new email is measured afresh.
    const [measured, setMeasured] = useState(html)
    if (measured !== html) {
        setMeasured(html)
        setLayoutWidth(null)
        setBodyHeight(null)
    }
    useEffect(() => {
        const box = boxRef.current
        if (!box || typeof ResizeObserver !== 'function') return
        const observer = new ResizeObserver(() => setRoom(Math.round(box.clientWidth)))
        observer.observe(box)
        return () => observer.disconnect()
    }, [])
    useEffect(() => {
        const onMessage = (event: MessageEvent) => {
            const own = frameRef.current?.contentWindow
            if (!own || event.source !== own) return
            const size = readSize(event.data)
            if (!size) return
            // The width the body needs, once it overflows the frame: a fixed layout's, whatever the panel's width.
            if (size.width > size.client + 1) setLayoutWidth((current) => Math.max(current ?? 0, size.width))
            setBodyHeight(size.height)
        }
        window.addEventListener('message', onMessage)
        return () => window.removeEventListener('message', onMessage)
    }, [])
    const scale = layoutWidth !== null && room > 0 && layoutWidth > room ? room / layoutWidth : 1
    return {
        frameRef,
        boxRef,
        layoutWidth: scale < 1 ? layoutWidth : null,
        scale,
        height: bodyHeight === null ? null : Math.ceil(bodyHeight * scale),
    }
}

/** In the page for a reader, out of sight. */
const forReaders = {
    position: 'absolute',
    width: 1,
    height: 1,
    margin: -1,
    padding: 0,
    overflow: 'hidden',
    clip: 'rect(0 0 0 0)',
    whiteSpace: 'normal',
    border: 0,
} as const

export function TourEmailCard({
    email,
    to,
    from,
    show,
    outside,
    onEscape,
}: {
    email: MailItem
    to: string
    from: string | null
    show: { sent: boolean; banner: boolean }
    outside: OutsideView | null
    onEscape: () => void
}) {
    const t = useTranslations('simulator')
    const locale = useLocale()
    const timeZone = useDisplayTimeZone()
    const words = useMemo(() => emailText(email.html), [email.html])
    const frameDocument = useMemo(() => emailFrameDocument(email.html, newNonce()), [email.html])
    const { frameRef, boxRef, layoutWidth, scale, height } = useEmailFit(email.html)
    return (
        <TourDialog
            testId="tour-stage-email"
            heading={outside ? outside.place : t('tourOutsidePlaceEmail')}
            outside={outside}
            zIndex={STAGE_Z}
            onEscape={onEscape}
            width="min(720px, 100%)"
            fill
        >
            {show.banner ? (
                <Text
                    size="xs"
                    fw={700}
                    data-testid="tour-stage-email-banner"
                    style={{
                        color: tourToken('banner-fg'),
                        background: tourToken('banner-bg'),
                        borderRadius: 6,
                        padding: '4px 8px',
                    }}
                >
                    {t('tourEmailBanner')}
                </Text>
            ) : null}
            <Stack gap={4}>
                {from === null ? null : <Field label={t('tourEmailFrom')}>{from}</Field>}
                <Field label={t('tourEmailTo')}>{to}</Field>
                <Field label={t('tourEmailSubject')}>{email.subject}</Field>
                {show.sent ? <Field label={t('tourEmailSent')}>{formatWhen(email.at, locale, timeZone)}</Field> : null}
            </Stack>
            <div style={forReaders} data-testid="tour-stage-email-text">
                {words}
            </div>
            <div
                ref={boxRef}
                data-testid="tour-stage-email-box"
                style={{
                    position: 'relative',
                    overflow: 'hidden',
                    // It fills the panel's room (the card takes the room above the bar, ./tour-stage.tsx `fill`), from a
                    // floor of 160 px, and grows to the whole body, so the panel's own scroll reaches its end: the frame
                    // takes no wheel or touch (safeinsights/sssb#677, #761).
                    flex: `1 0 ${Math.max(160, height ?? 0)}px`,
                    borderRadius: 8,
                    background: '#fff',
                }}
            >
                <iframe
                    ref={frameRef}
                    srcDoc={frameDocument}
                    // An opaque origin, as the Simulator's mail pane gives caught email: scripts are allowed only so the
                    // card's own can report the body's size, and the document's policy runs no other.
                    sandbox="allow-scripts"
                    tabIndex={-1}
                    aria-hidden
                    // Out of reach entirely, as every other frame is while a tour runs: no focus, no pointer, no keys.
                    inert
                    title={t('tourEmailFrameTitle')}
                    data-testid="tour-stage-email-body"
                    style={{
                        pointerEvents: 'none',
                        position: 'absolute',
                        top: 0,
                        left: 0,
                        // A body laid out wider than the panel keeps its layout, scaled down to the panel's width; its
                        // frame is then taller in its own pixels, so that it still reaches the box's foot once scaled.
                        width: layoutWidth === null ? '100%' : `${layoutWidth}px`,
                        height: `${100 / scale}%`,
                        transform: scale < 1 ? `scale(${scale})` : undefined,
                        transformOrigin: '0 0',
                        border: 0,
                        background: '#fff',
                    }}
                />
            </div>
        </TourDialog>
    )
}
