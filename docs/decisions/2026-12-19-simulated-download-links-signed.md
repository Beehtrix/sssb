# Simulated download links are signed with a subkey of the upload secret, and refused with 403

2026-12-19 · `fix/fake-signed-downloads` · the fake-vs-real divergence review (H2)

`fakeStorage.getSignedDownloadUrl` returned the bare path `/api/storage/<key>` and ignored its expiry, and the route
that serves it checked only `isSimulated`. In production an S3 link expires (900 s by default, 300 s for a copy of a
person's data), so a stored or leaked link worked forever in dev and on a hosted demo, which serves any stored object to
whoever has its path.

- **The link is `?expires=<unix seconds>&signature=<hex>`**, the HMAC over `key\nexpires`. The expiry is inside the
  signature, so editing it fails the signature, and is judged after it, so the time trusted is the one that was signed.
  `expiresInSeconds` defaults to 900, as the real adapter's does; a value that is not above zero, or above 604,800 (the 7 days SigV4 allows a presigned
  GET, which the real adapter's presigner refuses), throws, so the fake mints no link the real one would not.
- **The key is a subkey of the upload secret**, `HMAC(upload-secret, 'download-url')`, not the secret itself. The
  brief said to reuse the upload signing "with the same secret"; the secret is the same file, and the label keeps the
  two kinds of signature apart. Signing `key\nexpires` with the raw secret could collide with an upload target's
  `key\ncontent-type\nmax-bytes\nexpires` for a key that holds newlines. A test builds that colliding key and pins that
  an upload signature is no download signature.
- **The check is a kit helper**, `refuseUnsignedDownload(request, key)` in `@sssb/kit/adapters/fake/storage` (already a
  published subpath, so no `exports` change), returning the 403 or `null`. The showcase's route keeps its simulated-mode
  404 first, which is what its authorization exemption's gate reads, then calls the helper. The starter has no such
  route, so `sssb remove-items`' diffs and the generator's template are untouched.
- **403, not 404**, for an unsigned, tampered or expired link (`signature-invalid`, `link-expired`), as S3 answers a bad
  presigned GET and as the upload endpoint answers a bad target. A missing object behind a good link stays 404.
- **No session check.** A presigned URL is the authority in production, so the twin takes none; what it now has is a
  lifetime and a signature. Time is `Date.now()`, as the upload targets' is, not the Simulator's world clock (finding
  11 of the review: expiries judged by the database clock are real time too).
- **Callers.** The showcase's attachments and jobs routes mint a fresh link per request, and the personal-data
  download redirects to the link it just minted, so none stores one. The static demo has no download route (its twin
  returns no `downloadUrl`), so it has nothing to sign.
