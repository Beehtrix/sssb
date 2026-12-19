---
'@sssb/tools': minor
---

### `sssb package-server` leaves `.env` files out of the artifact, and its `--out` guard compares path segments

**Kind.** operator

**Action.** required

**What changed.** Next copies an app's `.env` files into its standalone build, and `sssb package-server` copied them
into `server/` and `server.zip`. It now leaves out every file named `.env` or `.env.*`, linked or not, wherever it is
in the tree: the server's environment is the Lambda's, which the deployment supplies. Next's standalone server loads
`.env` and `.env.production` from its directory when it starts, so a packaged server no longer reads values from
them. And `--out` refused a directory inside an input of the package only when the relative path did not begin with `..`, so a name such as `public/..x`
passed and the copy then failed inside `public/`; it now compares path segments.

**To adopt.** Before upgrading, move every value your server reads at run time from a `.env` file (`.env.production`
included) into the server function's environment: `server.addEnvironment(name, value)` on your `SssbApp` (its `server` is the
function), or the Lambda's configuration where you deploy it yourself. A secret goes in a secret store, never in a `.env` file. Values Next inlines at build time
(`NEXT_PUBLIC_*`) are unchanged.
