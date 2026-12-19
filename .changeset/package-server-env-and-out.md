---
'@sssb/tools': patch
---

### `sssb package-server` leaves `.env` files out of the artifact, and its `--out` guard compares path segments

**Kind.** none

**Action.** none

**What changed.** Next copies an app's `.env` files into its standalone build, and `sssb package-server` copied them
into `server/` and `server.zip`. It now leaves out every file named `.env` or `.env.*`, linked or not, wherever it is
in the tree: the server's environment is the Lambda's, which the deployment supplies. And `--out` refused a directory
inside an input of the package only when the relative path did not begin with `..`, so a name such as `public/..x`
passed and the copy then failed inside `public/`; it now compares path segments.
