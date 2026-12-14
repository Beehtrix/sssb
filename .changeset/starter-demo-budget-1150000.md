---
'@sssb/create': patch
---

### The starter's static-demo budget is 1150000

**Kind.** scaffold

**Action.** optional

**What changed.** The guided tour's fixes grew the starter's static demo from 1031755 to 1046491 bytes, and SSSB's
showcase demo to 1143459, past the starter's budget of 1130000. The budget, the argument of `check:demo-size` in the
app's `package.json`, is now 1150000, by the rule `DEMO-SIZE.md` keeps: room to grow to the size of SSSB's showcase,
rounded up.

**To adopt.** A workspace generated earlier keeps its own number. If `pnpm check:demo-size` fails after the upgrade and
your app has not grown on its own, set the number in your app's `package.json` to 1150000 (or to what your app measures
plus the headroom you want) and note it under "Changes" in your `DEMO-SIZE.md`.
