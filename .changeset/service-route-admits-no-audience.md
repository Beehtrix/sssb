---
'@sssb/kit': minor
---

### A token with no audience reaches only the service routes that admit it

**Kind.** seam

**Action.** required

**What changed.** Since 0.26.0, a key an operator named for a caller that sends no audience
(`service_keys.no_audience_reason`) let that key's audience-less tokens through every route that calls
`verifyServiceCaller`, not only the route the caller needs. Now such a token is refused, with the same 401 as any other
failure, unless the route passes `{ allowNoAudience: true }` as `verifyServiceCaller`'s new third argument, its
options. It takes both: the reason on the key and the option on the route. A token that names your app is unaffected,
and the identity still says `noAudience: true` where one with none is admitted.

**To adopt.** Required if an operator has set `no_audience_reason` on any of your service keys since 0.26.0: in the
same upgrade, pass the option on that caller's routes, or that caller gets a 401 from then on. First let the
wrapper that verifies your `service/` routes' callers (`withServiceCaller`, as SSSB's showcase names it) take them: a second parameter,
`options?: ServiceCallerOptions` (a type from `@sssb/kit/service-auth/verify`), handed on as
`verifyServiceCaller(db, request, options)`. Then pass the option on each route that caller calls, and on no other:

```ts
export const GET = withServiceCaller(
    async ({ actor, identity }) => {
        /* as before */
    },
    { allowNoAudience: true },
)
```

Any other route of yours that refused such a caller by reading `identity.noAudience` may stop: it never sees one now.
To find the named keys, as the table's owner:
`SELECT id, org_id, no_audience_reason FROM service_keys WHERE no_audience_reason IS NOT NULL AND revoked_at IS NULL`.
No such key: nothing to do.

The authorization scan now reads only the first argument of a `withServiceCaller(…)` call as the route's handler, so a
function given anywhere else in that call no longer counts as authorizing. A wrapper of yours that takes the handler in
another place fails the scan until it takes it first, as `withServiceCaller(handler, options)`.

**Now deletable.** A check of `identity.noAudience` that refuses such a caller on a route it has no business with.
