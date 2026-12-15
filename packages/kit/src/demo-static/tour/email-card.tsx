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
 * pixels wide, with the nonce of the document that sent it. The frame is sandboxed to an opaque origin (the email is
 * untrusted), so the card cannot read its document: the frame says, from a script of the card's own.
 */
const SIZE_MESSAGE = 'sssbTourEmailSize'
/** The largest size a frame's report is taken at, a larger one as this: past it the body is a page no card shows whole. */
const MAX_SIDE = 20_000
/** How many times a frame is widened for one email (`useEmailFit`). */
const MAX_WIDENINGS = 3

/** A nonce no email can know in advance: the only script the frame's policy runs is the one that carries it. */
function newNonce(): string {
    const bytes = new Uint8Array(16)
    crypto.getRandomValues(bytes)
    return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

/**
 * The frame's policy: the card's script and nothing else runs, nothing is framed or embedded, nothing is fetched by
 * script, and no form is sent. Styles, images, fonts and media still load, as they would in a mail client.
 */
function framePolicy(nonce: string): string {
    return [
        "default-src 'none'",
        `script-src 'nonce-${nonce}'`,
        "style-src 'unsafe-inline' * data:",
        'img-src * data: blob:',
        'font-src * data:',
        'media-src * data: blob:',
        "base-uri 'none'",
        "form-action 'none'",
    ].join('; ')
}

/**
 * A doctype for a parsed document that had one, or nothing. Always the plain one: a `srcdoc` document is never laid out
 * in quirks or limited-quirks mode, whatever its doctype says (HTML's "initial" insertion mode exempts an iframe srcdoc
 * document from both), so the email's own changes nothing in the frame; and its name and identifiers are text the
 * email wrote, which is never written back into markup.
 */
function doctypeOf(document: Document): string {
    return document.doctype ? '<!DOCTYPE html>' : ''
}

/** What a parsed email holds that the frame must not get: each `<meta http-equiv="refresh">` and `<noscript>`. */
function hazards(parsed: Document): { refresh: Element[]; noscript: Element[] } {
    return {
        refresh: [...parsed.querySelectorAll('meta[http-equiv]')].filter(
            (meta) => (meta.getAttribute('http-equiv') ?? '').trim().toLowerCase() === 'refresh',
        ),
        noscript: [...parsed.querySelectorAll('noscript')],
    }
}

/**
 * The email rid of what a frame that runs scripts would read otherwise than the card does. A refresh: such a frame follows
 * one (the sandbox stops it only while scripts are off), and the document it loads carries none of the frame's policy. A
 * `<noscript>`: a document that runs scripts reads its content as text, one that does not (the card's parse, and the
 * frame before safeinsights/sssb#761) as markup, so a refresh can hide from one inside it; its content is kept, as the
 * frame that ran no script showed it. An email with neither is framed exactly as it came; one with either is parsed into
 * a document that is never shown and runs nothing, cleared, and written out again.
 */
function scrubbed(html: string): string {
    const parsed = new DOMParser().parseFromString(html, 'text/html')
    const { refresh, noscript } = hazards(parsed)
    if (refresh.length === 0 && noscript.length === 0) return html
    for (const element of noscript) element.replaceWith(...element.childNodes)
    for (const meta of refresh) meta.remove()
    return `${doctypeOf(parsed)}${parsed.documentElement.outerHTML}`
}

/**
 * The frame's document: the email, led by its policy (`framePolicy`) and the card's script, which reports the body's
 * size as it is parsed, once it loads and whenever it changes (an image arriving, the frame resized). Both go before any
 * of the email's markup, so nothing the email leaves open (a comment, a `<textarea>`) can swallow them, and after its
 * doctype, if it has one, which a parser reads only at the start (a `srcdoc` document is laid out in standards mode
 * either way). The height is the document's content, not the frame's viewport, so a frame taller than an ordinary body
 * does not hold the card at its own height.
 *
 * Null when the document, read exactly as the frame would get it, does not open its head with the policy and the card's
 * script, or still holds a refresh or a `<noscript>` (markup that writing it out again turned into one), or holds a
 * declarative shadow root, whose content the card's parse never reads: the card then frames the email with no script
 * at all, as before. Whether a parser runs scripts changes how it reads a `<noscript>`
 * and nothing else, so a document with none has the same head and the same refreshes in the card's parse and the
 * frame's.
 */
export function emailFrameDocument(html: string, nonce: string): string | null {
    try {
        const email = scrubbed(html)
        const policy = `<meta http-equiv="Content-Security-Policy" content="${framePolicy(nonce)}">`
        const report = [
            `<script nonce="${nonce}">(function () {`,
            'var root = document.documentElement;',
            'function report() {',
            'var body = document.body;',
            'var height = Math.max(root.getBoundingClientRect().height, body ? body.scrollHeight : 0);',
            `parent.postMessage({ ${SIZE_MESSAGE}: { nonce: '${nonce}', width: root.scrollWidth, client: root.clientWidth, height: Math.ceil(height) } }, '*');`,
            '}',
            'report();',
            "addEventListener('DOMContentLoaded', report);",
            "addEventListener('load', report);",
            "if (typeof ResizeObserver === 'function') new ResizeObserver(report).observe(root);",
            '})()</script>',
        ].join('')
        // HTML's whitespace only: a character JavaScript's `\s` also takes (a no-break space) is text to the parser,
        // which then reads the doctype after it as nothing and puts the policy in the body, where it does not apply.
        const doctype = /^[\t\n\f\r ]*<!doctype[^>]*>/i.exec(email)
        const head = doctype ? doctype[0] : ''
        // Its own head, opened and closed: the policy is in a head whatever the email begins with. The email's own `<html>`
        // and `<head>` that follow add their attributes and their head's content to these, as a parser does.
        const framed = `${head}<html><head>${policy}${report}</head>${email.slice(head.length)}`
        const parsed = new DOMParser().parseFromString(framed, 'text/html')
        const left = hazards(parsed)
        // The policy and the card's script lead the head, where the policy applies to all that follows.
        const [first, second] = [...parsed.head.children]
        const leads =
            first?.tagName === 'META' &&
            first.getAttribute('http-equiv') === 'Content-Security-Policy' &&
            first.getAttribute('content') === framePolicy(nonce) &&
            second?.tagName === 'SCRIPT' &&
            second.getAttribute('nonce') === nonce
        // A declarative shadow root (`<template shadowrootmode>`) is markup the card's parse keeps inert, as a template's
        // content, and the frame's parser attaches as a live tree: what it holds the checks above never see, so such an
        // email is framed with no script, as one the card cannot check.
        const shadowRoot = parsed.querySelector('template[shadowrootmode], template[shadowroot]') !== null
        return leads && !shadowRoot && left.refresh.length === 0 && left.noscript.length === 0 ? framed : null
    } catch {
        return null
    }
}

/** A size the frame's current document reported, read defensively: anything else on the channel is ignored. */
function readSize(data: unknown, nonce: string): { width: number; client: number; height: number } | null {
    if (typeof data !== 'object' || data === null) return null
    const size = (data as Record<string, unknown>)[SIZE_MESSAGE]
    if (typeof size !== 'object' || size === null) return null
    const { nonce: sent, width, client, height } = size as Record<string, unknown>
    if (sent !== nonce) return null
    const fine = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0
    if (!fine(width) || !fine(client) || !fine(height)) return null
    const most = (value: number) => Math.min(value, MAX_SIDE)
    return { width: most(width), client: most(client), height: most(height) }
}

/**
 * How the body's frame sits in the panel, from what the frame's document `nonce` reports (`emailFrameDocument`): as wide
 * as the body is laid out (`layoutWidth`, null for the panel's width) and scaled down to the panel (`scale`), and at least
 * as tall as the body at that scale (`height`, null until the frame has said). Without a report (a host whose own policy
 * refuses the frame's script, or an email framed with no script at all) the frame keeps its plain fill.
 *
 * The frame is widened to the width the body overflowed it with: a fixed layout then fits and says so. It is widened
 * again for a body that grows wider still (an image that arrives later), at most `MAX_WIDENINGS` times per email: a body
 * that overflows at every width (`width: 100%` and a padding) would otherwise widen the frame for ever. What it still
 * overflows by is cut off, as before.
 */
function useEmailFit(nonce: string) {
    const frameRef = useRef<HTMLIFrameElement>(null)
    const boxRef = useRef<HTMLDivElement>(null)
    const [room, setRoom] = useState(0)
    const [widened, setWidened] = useState<{ width: number; times: number } | null>(null)
    const [bodyHeight, setBodyHeight] = useState<number | null>(null)
    // A new email (a new document, so a new nonce) is measured afresh.
    const [measured, setMeasured] = useState(nonce)
    if (measured !== nonce) {
        setMeasured(nonce)
        setWidened(null)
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
            const size = readSize(event.data, nonce)
            if (!size) return
            if (size.width > size.client + 1)
                setWidened((current) => {
                    if (!current) return { width: size.width, times: 1 }
                    if (current.times >= MAX_WIDENINGS || size.width <= current.width + 1) return current
                    return { width: size.width, times: current.times + 1 }
                })
            setBodyHeight(size.height)
        }
        window.addEventListener('message', onMessage)
        return () => window.removeEventListener('message', onMessage)
    }, [nonce])
    const layoutWidth = widened?.width ?? null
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
    const nonce = useMemo(() => (email.html ? newNonce() : ''), [email.html])
    const frameDocument = useMemo(() => emailFrameDocument(email.html, nonce), [email.html, nonce])
    const { frameRef, boxRef, layoutWidth, scale, height } = useEmailFit(nonce)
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
                    // A frame of each kind is an element of its own: a sandbox takes effect only on the frame's next
                    // document, so it is never changed on a frame already showing one.
                    key={frameDocument === null ? 'plain' : 'measured'}
                    ref={frameRef}
                    // An opaque origin, as the Simulator's mail pane gives caught email: scripts are allowed only so the
                    // card's own can report the body's size, and the document's policy runs no other. An email the card
                    // cannot frame that way (`emailFrameDocument`) is framed as it came, with no script at all.
                    sandbox={frameDocument === null ? '' : 'allow-scripts'}
                    srcDoc={frameDocument ?? email.html}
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
