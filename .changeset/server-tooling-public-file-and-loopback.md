---
'@sssb/tools': patch
---

### `sssb package-server` refuses a `public` that is a file, and `sssb check-server` asks where it proved its port free

**Kind.** none

**Action.** none

**What changed.** `sssb package-server` refused nothing when `public` (or `.next/static`) was a file, or a link to one, and crashed with `EISDIR` after it had emptied `--out`. It now refuses it, naming it, before `--out` is touched. `sssb check-server` proves its port free on the address `localhost` resolves to first (`::1` or `127.0.0.1`) and now asks the bundle's server there, where it asked `localhost`, which falls back to the other family while the server is starting and could take an unrelated service on that port for the bundle.
