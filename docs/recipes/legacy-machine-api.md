# Recipe: keep an old machine API working

Your app replaces one that other systems already call, and some of those systems cannot be changed. They call an old
address, send a signed token only as `Authorization: Bearer`, and may leave the audience out of it. This recipe serves
them from SSSB's own service routes, so they get the same checks as any other machine caller.

**Why it is a recipe.** The addresses, and what they answer, are your old app's. What SSSB ships is the parts: the
service-token verifier, the key that may send no audience, and the header copy at the edge.

## What you need

| The old caller                                  | What lets it in                                        |
| ----------------------------------------------- | ------------------------------------------------------ |
| calls an old address                            | a rewrite in your proxy (step 1)                       |
| sends its token only as `Authorization: Bearer` | `SssbApp`'s `serviceTokenFromBearer` (step 2)          |
| signs tokens with no `aud`                      | a reason on its one key, and its routes' word (step 3) |
| sends a body over 1 MB                          | nothing: it must change (below)                        |

Its tokens must otherwise be what SSSB verifies: RS256, `iss` your team's slug, `iat` and `exp`.

## 1. Rewrite the old address to a `service/` route

Write the route under `apps/<app>/src/app/api/service/`, wrapped in `withServiceCaller`, as you would for a new caller. Then, in
`apps/<app>/src/proxy.ts`, serve the old address from it:

```ts
export default withAuthProxy((request) => {
    const { pathname } = request.nextUrl
    if (pathname === '/api/v1/jobs' || pathname.startsWith('/api/v1/jobs/')) {
        const url = request.nextUrl.clone()
        url.pathname = `/api/service/jobs${pathname.slice('/api/v1/jobs'.length)}`
        return NextResponse.rewrite(url)
    }
    return isApiRoute(pathname) ? NextResponse.next() : locales(request)
})
```

The method, the query, the headers and the body go along. The showcase does exactly this: `apps/showcase/src/proxy.ts`,
with `apps/showcase/tests/e2e/legacy-service-path.spec.ts` calling it.

- **Why not a route file at the old address.** The authorization scan lets a route be called by a machine only under
  `service/`. Anywhere else a mutation must open with the cross-site guard, which refuses a body that is not JSON.
- **An old address outside `/api` that has a dot in it** (`/export/v1.0/jobs`) never reaches the proxy, whose
  matcher leaves such paths out as static files. Add it to `config.matcher`.
- **An old address that ends in a slash** is answered by Next with a redirect to the one without, before your proxy runs,
  and an old client may not follow it. Set `skipTrailingSlashRedirect: true` in `next.config.ts` and match both.
- **If the old API answered in another shape**, write a `service/` route of its own for it, and keep the new one clean.

## 2. Let the Bearer token through the distribution

Behind `SssbApp`, CloudFront signs every request it sends your server, and its signature replaces the `Authorization`
header. Turn on the copy by adding one line to the `SssbApp` your `apps/<app>/infra/app.ts` already builds. Change
nothing else there: the construct's id (`'Default'`) names every resource under it, the database and the buckets
included, and another id would replace them.

```ts
serviceTokenFromBearer: true,
```

The distribution's viewer-request function then copies `Authorization: Bearer <token>` into `x-sssb-service-token`
before CloudFront signs, unless the caller sent that header itself. It does so on every path, and that gives nobody
anything: any caller may send that header to any path, and only the service routes read it. SSSB's error reports scrub
it, as they do `Authorization`; if you log request headers yourself, leave it out too.

**Don't put an API Gateway beside the distribution for this.** It would be a second public way in, with its own
firewall, logs and limits to keep. Your server also believes `x-forwarded-host` and `x-sssb-viewer-address` because only the distribution can
reach it, so a gateway that invokes the function lets its callers choose both. If you must have one, have it overwrite
both headers itself, and route nothing but the service paths to your server.

## 3. If its tokens have no audience

Name its key, and only its key: "Machines that call your app: service keys" in
[`docs/adopting-reference.md`](../adopting-reference.md) has the statement, and what you accept by running it.

Then admit its tokens on the routes it calls, and only those, with `allowNoAudience` on `withServiceCaller` itself, not
a wrapper of your own:

```ts
export const POST = withServiceCaller(
    async ({ actor, identity }) => {
        /* authorize, then act, as on any service route */
    },
    { allowNoAudience: true },
)
```

A named key reaches no route that does not pass it: a token with no audience gets the same 401 there as any failure.
The option is the route's, not the address's: where step 1 sends the old address to a route new callers also use, the
named key's tokens are admitted at the new address too, which gives them nothing the old one does not.

With an audience or without, a service token is not single-use: whoever captures one can use it until it
expires, at most 15 minutes after it was issued, or 5 without an audience. A route can hold it to less, in seconds:
`{ allowNoAudience: true, maxTokenAge: 120 }` for a caller whose tokens live a minute. Keep the old caller's tokens out
of logs.

## What this cannot do

A body over 1 MB answers 413 at the distribution, whoever sends it. A caller that sends more must change, to the direct
upload that "Machines that call your app: service keys" in [`docs/adopting-reference.md`](../adopting-reference.md)
describes.

## Before you rely on it

The cutover rows `service-token-from-bearer` and `service-keys` prove the two halves on your own deployment: nothing in
SSSB's tests runs CloudFront.
