---
'@sssb/kit': minor
---

### Simulated download links are signed and expire, and the route that serves them must check

**Kind.** seam

**Action.** required

**What changed.** Under `pnpm dev` and on a hosted demo, the fake storage's `getSignedDownloadUrl(key, expiresInSeconds)` returned the bare path `/api/storage/<key>`, which never expired and needed no session, where an S3 link lasts 900 seconds (a copy of a person's data, 300). It now carries an expiry and an HMAC over the key and that expiry (`?expires=…&signature=…`, signed with the secret that signs upload targets), and the new `refuseUnsignedDownload(request, key)` from `@sssb/kit/adapters/fake/storage` answers 403 to a link that is unsigned, tampered with or expired. The route that serves those links, `src/app/api/storage/[...key]/route.ts`, is the app's own (the generated app has none), and the authorization scan (the conformance suite's `authz-mutations` check) now holds its exemption to that call: a copy that does not make it would serve any stored key to anyone who has its path, and fails the check. A link's expiry is judged on real time, not the Simulator's world clock.

**To adopt.** If your app has `src/app/api/storage/[...key]/route.ts` (a copy of SSSB's demonstration app's, say), add, after its simulated-mode 404 and before it reads the object, `const refused = refuseUnsignedDownload(request, key.join('/'))` and `if (refused) return refused`, with `refuseUnsignedDownload` from `@sssb/kit/adapters/fake/storage`, and take the route's first parameter as `request`, not `_request`. Mint a link when someone asks for it, from the key you stored, and never keep one: a link stored or sent as a bare path no longer works, and a signed one fails after its lifetime in dev, as it does in production.
