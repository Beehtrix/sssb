---
'@sssb/kit': minor
---

### The simulated download route is the kit's handler, which the authorization scan requires

**Kind.** seam

**Action.** required

**What changed.** The route that serves simulated download links, `src/app/api/storage/[...key]/route.ts`, is now SSSB's
handler, `simulatedDownloadGET` from the new `@sssb/kit/server-lib/simulated-storage-handlers`: it answers 404 outside
simulated mode, 403 to a link that is unsigned, signed for another key or expiry, or expired, and otherwise serves the
object as an attachment. The authorization scan's exemption for that path used to hold for any handler that opened with
the simulated-mode 404, so a copy of the route that never checked the link passed it and served any stored key to anyone
who had its path, on a hosted demo too. The exemption now holds only where the route's `GET` is the kit's handler
(re-exported, or imported and exported as it is), so the conformance suite's `authz-mutations` check fails a handler of
the app's own at that path, one that checks the link itself or calls the kit's handler from its own body included.

**To adopt.** If your app has `src/app/api/storage/[...key]/route.ts` (the generated app has none), replace its body
with one line:

```ts
export { simulatedDownloadGET as GET } from '@sssb/kit/server-lib/simulated-storage-handlers'
```

**Now deletable.** A hand-written download route that reads `storage.get(key.join('/'))` after `if (!isSimulated)`, with
or without a call to `refuseUnsignedDownload`.
