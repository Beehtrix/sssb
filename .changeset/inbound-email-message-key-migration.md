---
'@sssb/kit': minor
---

### A framework migration adds a message key to inbound email

**Kind.** migration

**Action.** required

**What changed.** Framework migration `0032_inbound_email_message_key` adds a nullable text column, `message_key`, to
`inbound_emails`, with a unique index on `(tenant_id, message_key)`. Existing rows keep NULL, which never collides. The
column holds a SHA-256 digest of the recipient and the `Message-Id`, which names no one, so the erasure leaves it and a
person's copy of their data leaves it out. The table's grants cover it. The new server writes the column on every
inbound email, so until the database is migrated, inbound mail is answered with a 500 and the provider retries it.

**To adopt.** Required for an app that takes inbound email: run the migrator before the new server takes any traffic.
Other apps run it with the release as usual.
