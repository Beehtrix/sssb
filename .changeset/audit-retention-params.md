---
'@sssb/create': patch
---

### `config/params.ts` declares how long the audit trail is kept

**Kind.** scaffold

**Action.** optional

**What changed.** A generated app's `config/params.ts` has an `audit` group holding `retentionDays: undefined`, which
`SssbApp` reads (safeinsights/sssb#982). Left undefined, the trail is kept forever, as for an app that leaves the group
out.

**To adopt.** Add the group to your `config/params.ts`, beside `ui`, if you want the setting written down; leaving it
out keeps the trail forever:

```ts
audit: {
    // How many days the audit trail is kept, from 30 to 36500; SssbApp sets AUDIT_RETENTION_DAYS from it, and the
    // scheduled tick deletes what is older, from the start of that day, a batch per tenant per tick. Left undefined,
    // the trail is kept forever.
    retentionDays: undefined as number | undefined,
},
```
