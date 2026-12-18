---
'@sssb/kit': minor
---

### `verifyAndClaimMailgunWebhook` claims Mailgun's token in the shared replay store

**Kind.** seam

**Action.** optional

**What changed.** `@sssb/kit/service-auth/mailgun` adds `verifyAndClaimMailgunWebhook(fields, { replayStore?, now? })`.
It checks the signature and freshness as `verifyMailgunWebhook` does, throwing at the call, then claims the request in
the replay store, in real mode the database every server instance shares, and resolves to `{ release }` for a handler
that throws or answers 5xx. Both verifiers, and `verifyMailgunSignature` (`@sssb/kit/core/webhook-signing`), now refuse
a timestamp that is not whole seconds in digits alone (`1700000000e0`, `1700000000.0`, ` 1700000000`), which `Number()`
read as the same instant: Mailgun signs the timestamp and the token with no separator between them, so a captured
request could move characters from its token into its timestamp under the same signature and be taken for another
request. Mailgun sends digits. The synchronous `verifyMailgunWebhook` and `forgetMailgunToken` are deprecated: they cannot reach the database, so
their guard stays in the process, and in real mode `verifyMailgunWebhook` logs a warning once. A new published subpath,
`@sssb/kit/service-auth/replay-store`, holds the store both verifiers take (`WebhookReplayStore`, which
`StandardWebhookReplayStore` now names), the database store (`databaseReplayStore(db)`), which a route may pass as
`replayStore` to use the table in simulated mode too, and `inProcessReplayStore()`.

**To adopt.** In a `withMailgunSignature` of your own, replace the two calls:

```ts
import { AuthRequiredError } from '@sssb/kit/ports/errors'
import { type ClaimedMailgunWebhook, verifyAndClaimMailgunWebhook } from '@sssb/kit/service-auth/mailgun'

let claimed: ClaimedMailgunWebhook
try {
    claimed = await verifyAndClaimMailgunWebhook({ timestamp, token, signature })
} catch (error) {
    if (error instanceof AuthRequiredError) return Response.json({ error: 'unauthorized' }, { status: 401 })
    throw error
}
try {
    const response = await handler({ form, request })
    if (response.status >= 500) await claimed.release().catch(() => {})
    return response
} catch (error) {
    await claimed.release().catch(() => {})
    throw error
}
```

Await the call inside the `try` that answers the 401, as above: a bad signature throws at the call itself, which a
`.catch` chained on it never sees, and a call left unawaited claims nothing. SSSB's showcase wrapper is
`apps/showcase/src/app/api/webhooks/respond.ts` in SSSB's repository.

**Now deletable.** `forgetMailgunToken(token)` calls in a Mailgun wrapper, which `claimed.release()` replaces.
