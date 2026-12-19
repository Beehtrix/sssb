---
'@sssb/kit': patch
---

### Simulated download links are signed and expire

**Kind.** seam

**Action.** optional

**What changed.** Under `pnpm dev` and on a hosted demo, the fake storage's `getSignedDownloadUrl(key, expiresInSeconds)` returned the bare path `/api/storage/<key>`, which never expired and needed no session, where an S3 link lasts 900 seconds (a copy of a person's data, 300). It now carries an expiry and an HMAC over the key and that expiry (`?expires=…&signature=…`, signed with the secret that signs upload targets), and the new `refuseUnsignedDownload(request, key)` from `@sssb/kit/adapters/fake/storage` answers 403 to a link that is unsigned, tampered with or expired. A link stored or sent as a bare path no longer works.

**To adopt.** If your app copied the showcase's `src/app/api/storage/[...key]/route.ts`, add, after its simulated-mode 404 and before it reads the object: `const refused = refuseUnsignedDownload(request, key.join('/'))` and `if (refused) return refused`, and take the route's first parameter as `request`, not `_request`. Without it your route still serves the link, and any stored key to anyone who has its path. Mint a link when someone asks for it, from the key you stored, never keep one: it now fails after its lifetime in dev, as it does in production.

**Now deletable.** Nothing.
