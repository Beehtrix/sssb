---
'@sssb/cdk': patch
---

### The storage bucket expires machine uploads that were never confirmed

**Kind.** operator

**Action.** optional

**What changed.** `SssbApp` adds a lifecycle rule to its storage bucket: objects under `machine-uploads-staged/` expire
after 2 days. That prefix is where `@sssb/kit/server-lib/machine-upload` has an upload land before it is confirmed. The
next deploy updates the bucket in place, and nothing your app already stored is under that prefix unless you named one
so yourself.

**To adopt.** Nothing with `SssbApp`'s own bucket. If you bring your own and use machine uploads, give it the same rule.
