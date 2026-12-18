---
'@sssb/kit': minor
---

### `withServiceCaller` is the kit's, and the authorization scan accepts only the kit's

**Kind.** seam

**Action.** required

**What changed.** SSSB now ships the wrapper a `service/` route is: `withServiceCaller(handler, options?)` from
`@sssb/kit/server-lib/service-caller`. It verifies the machine caller (every failure the same 401
`{ error: 'unauthorized' }`), hands the handler `{ identity, actor, request, params }`, answers a refused state-machine
hop as 409 `{ error: 'invalid-transition', from, to }` and the port errors as `mapPortError` does, and hands `options`
(`allowNoAudience`, `maxTokenAge`) to `verifyServiceCaller`. The conformance suite's `authz-mutations` check now knows
the wrapper by the file it resolves to, as it knows `authorize`: a `withServiceCaller` of your own, however written, is
no longer the gate a `service/` route needs, and its `actor` is not taken for the caller (safeinsights/sssb#942). The
`actor` is taken for the caller only in a function nothing else can call: one written in place, or a named one that
is not exported and that the file names only as the wrapper's first argument. A service token whose `iss` holds a
control character is now refused with the 401, where it answered a 500.

**To adopt.** In every route under `src/app/api/service/`, import the wrapper from the kit, and keep the call as it is:

```ts
import { withServiceCaller } from '@sssb/kit/server-lib/service-caller'

export const POST = withServiceCaller<{ id: string }>(async ({ actor, identity, params }) => {
    /* authorize(actor, …), then answer */
})
```

A handler that is a named function stays unexported and is named only in `withServiceCaller(…)` calls: test it
through the route. A wrapper of yours that did more than verify and map errors (logging, an error of your own mapped to a status) does
that inside the handler now, or asks for an option in an issue.

**Now deletable.** Your own `withServiceCaller` (SSSB's docs pointed to the showcase's, in
`src/app/api/service/respond.ts`) and its test.
