---
'@sssb/create': patch
---

### `config/params.ts` declares the server's time limit

**Kind.** scaffold

**Action.** optional

**What changed.** A generated app's `config/params.ts` has a `server` group holding `timeoutSeconds: 30`, the server
function's timeout, which `SssbApp` reads (safeinsights/sssb#951). Thirty is the limit an app that leaves it out has.

**To adopt.** Add the group to your `config/params.ts`, beside `ui`, if you want the limit written down; leaving it out
keeps 30 seconds:

```ts
server: {
    // The server function's time limit, a whole number of seconds from 30 to 180; SssbApp sets the function's
    // timeout and SERVER_TIMEOUT_SECONDS from it, and SSSB derives the scheduled tick's windows from it.
    timeoutSeconds: 30 as number,
},
```
