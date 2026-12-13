---
'@sssb/create': patch
---

### The starter's static-demo budget is 1130000

**Kind.** scaffold

**Action.** optional

**What changed.** SSSB's showcase demo grew past the starter's budget of 1120000, so the budget, the argument of
`check:demo-size` in the app's `package.json`, is now 1130000, by the rule `DEMO-SIZE.md` keeps: room to grow to the
size of SSSB's showcase, rounded up.

**To adopt.** A workspace generated earlier keeps its own number. If `pnpm check:demo-size` fails after the upgrade and
your app has not grown on its own, set the number in your app's `package.json` to 1130000 (or to what your app measures
plus the headroom you want) and note it under "Changes" in your `DEMO-SIZE.md`.
