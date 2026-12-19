import * as Sentry from '@sentry/nextjs'
import { scrubDsc, scrubEvent, scrubSession, withoutQueries } from '../../observability/scrub'

type Client = NonNullable<ReturnType<typeof Sentry.getClient>>
type Span = Parameters<typeof Sentry.spanToJSON>[0]

const SEGMENT_NAME_SOURCE = 'sentry.segment.name.source'

/**
 * Cuts the query off a root span's live name as it ends. The span buffer writes a segment's live name into its
 * children's `sentry.segment.name` when it sends them, after `beforeSendSpan` has run (`refreshSegmentName`,
 * @sentry/core), and `@sentry/nextjs` renames a root it has rendered `/_error` for to the raw request target, query and
 * all (`enhanceHandleRequestRootSpan`). Registered after `init`, so it runs after the SDK's own `spanEnd` hooks, and
 * before the span is frozen. The rename keeps the name's source, which `updateName` would set to `custom`.
 */
function cutRootSpanName(span: Span): void {
    if (Sentry.getRootSpan(span) !== span) return
    const { name, attributes } = Sentry.spanToJSON(span) as { name?: unknown; attributes?: Record<string, unknown> }
    if (typeof name !== 'string') return
    const cut = withoutQueries(name)
    if (cut === name) return
    const source = attributes?.[SEGMENT_NAME_SOURCE]
    span.updateName(cut)
    if (typeof source === 'string') span.setAttribute(SEGMENT_NAME_SOURCE, source)
}

/**
 * The client's hooks the scrubbing needs beyond `beforeSend` and `beforeSendSpan`, which an event of another type than
 * an error, the SDK's internal exception event, a session envelope, the trace context (in every envelope's header and in outgoing `baggage`) and a
 * segment's live name all pass by. Both inits call it right after `Sentry.init`.
 */
export function registerScrubHooks(client: Client | undefined): void {
    // Every event passes this hook just before its envelope is built, so it scrubs every one. `beforeSend` sees error
    // events alone: a feedback event (`Sentry.captureFeedback`) carries the same request, breadcrumbs and user, and the
    // SDK's own "internal exception" event (a hint with `data.__sentry__`, raised when its pipeline rejects) is an
    // error event that skips `beforeSend` and the event processors (`_processEvent`, @sentry/core). An error event
    // `beforeSend` already scrubbed is scrubbed again, which changes nothing: `scrubEvent` is idempotent.
    client?.on('beforeSendEvent', (event) => {
        scrubEvent(event)
    })
    client?.on('beforeSendSession', (session) => scrubSession(session))
    client?.on('createDsc', (dsc) => scrubDsc(dsc))
    client?.on('spanEnd', (span) => cutRootSpanName(span))
}
