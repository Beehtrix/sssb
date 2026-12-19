import * as Sentry from '@sentry/nextjs'
import { scrubEvent, scrubSpan, scrubTelemetry } from '../../observability/scrub'
import { SENTRY_V10_BASELINE } from './baseline'
import { registerScrubHooks } from './hooks'

/**
 * Server/edge Sentry init (ADR-0010). Loaded ONLY when a DSN is configured (cutover row
 * `errors`) — importing @sentry/nextjs at all pulls OpenTelemetry hooks into every request, so
 * src/instrumentation.ts gates the dynamic import on the DSN.
 */
export function initServerSentry(): void {
    Sentry.init({
        dsn: (process.env as { NEXT_PUBLIC_SENTRY_DSN?: string }).NEXT_PUBLIC_SENTRY_DSN,
        tracesSampleRate: 0.1,
        ...SENTRY_V10_BASELINE,
        beforeSend: (event) => scrubEvent(event),
        beforeSendSpan: (span) => scrubSpan(span),
        beforeSendLog: (log) => scrubTelemetry(log),
        beforeSendMetric: (metric) => scrubTelemetry(metric),
    })
    registerScrubHooks(Sentry.getClient())
}
