---
'@sssb/kit': patch
---

### Simulated download links are signed and expire

**Kind.** none

**Action.** none

**What changed.** Under `pnpm dev` and on a hosted demo, the fake storage's `getSignedDownloadUrl(key, expiresInSeconds)` returned the bare path `/api/storage/<key>`, which never expired and needed no session, where an S3 link lasts 900 seconds (a copy of a person's data, 300). It now carries an expiry and an HMAC over the key and that expiry (`?expires=…&signature=…`, signed with the secret that signs upload targets), and the route that serves the links answers 403 to one that is unsigned, tampered with or expired, before it reads the object. That route is now the kit's handler, which an app re-exports: what an app with its own copy of the route does is the entry "The simulated download route is the kit's handler, which the authorization scan requires". A link stored or sent as a bare path no longer works, and a signed one fails after its lifetime in dev, as it does in production, so a link is minted when someone asks for it, from the stored key. Its expiry is judged on real time, not the Simulator's world clock. The check is also published on its own, as `refuseUnsignedDownload(request, key)` from `@sssb/kit/adapters/fake/storage`.
