---
'@sssb/create': patch
---

### The starter's static-demo budget is 1120000

**Kind.** scaffold

**Action.** optional

**What changed.** The guided tour's polish grew the starter's static demo to 1016579 bytes, past its budget of 1010000. The budget, the argument of `check:demo-size` in the app's `package.json`, is now 1120000, following the
rule `DEMO-SIZE.md` keeps: room to grow to the size of SSSB's showcase, rounded up.

**To adopt.** A workspace generated earlier keeps its own number. If `pnpm check:demo-size` fails after the upgrade
and your app has not grown on its own, set the number in your app's `package.json` to 1120000 (or to what your
app measures plus the headroom you want) and note it under "Changes" in your `DEMO-SIZE.md`.
