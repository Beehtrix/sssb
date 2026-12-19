import * as Sentry from '@sentry/nextjs'
import { scrubDsc, scrubEvent, scrubSession, scrubSpan } from '../../observability/scrub'
import { SENTRY_V10_BASELINE } from './baseline'

/** Browser Sentry init (ADR-0010) — dynamically imported only when a DSN is configured. */
export function initClientSentry(): void {
    Sentry.init({
        dsn: (process.env as { NEXT_PUBLIC_SENTRY_DSN?: string }).NEXT_PUBLIC_SENTRY_DSN,
        tracesSampleRate: 0.1,
        ...SENTRY_V10_BASELINE,
        beforeSend: (event) => scrubEvent(event),
        beforeSendSpan: (span) => scrubSpan(span),
    })
    // A session envelope, and the trace context in every envelope's header and outgoing `baggage`, pass neither callback
    // above: the client's hooks are the one place to reach them.
    const client = Sentry.getClient()
    client?.on('beforeSendSession', (session) => scrubSession(session))
    client?.on('createDsc', (dsc) => scrubDsc(dsc))
}

export function forwardRouterTransition(href: string, navigationType: string): void {
    Sentry.captureRouterTransitionStart(href, navigationType)
}
