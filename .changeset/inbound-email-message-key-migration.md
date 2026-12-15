---
'@sssb/kit': minor
---

### A framework migration lets inbound email tell a redelivery from a new message

**Kind.** migration

**Action.** required

**What changed.** Framework migration `0032_inbound_email_redelivery` adds two nullable columns to `inbound_emails`:
`message_key`, with a unique index on `(tenant_id, message_key)`, and `handler_started_at`. Existing rows keep NULL in
both, which never collides. `message_key` holds a SHA-256 digest of the recipient, the `Message-Id`, the claimed sender
and the DKIM verdict, which holds no address (it is not salted, so whoever holds the email can compute it), and `handler_started_at` the time a handler was called, so the erasure leaves both and a person's copy of their
data leaves both out. The table's grants cover them. The new server writes them on every inbound email, so until the
database is migrated, inbound mail is answered with a 500 and the provider retries it.

**To adopt.** Required for an app that takes inbound email: run the migrator before the new server takes any traffic.
Other apps run it with the release as usual.
