---
'@sssb/tools': minor
---

### `sssb check-server` listens on loopback only, and `sssb package-server` refuses a link out of the app

**Kind.** operator

**Action.** required

**What changed.** `sssb check-server` started the unpacked server on every address (`HOSTNAME=0.0.0.0`) for the
length of the check; it now binds loopback alone (`HOSTNAME=localhost`, asked at `localhost`), so nothing on the network
can reach the stand-in server while it runs. `sssb package-server` followed every link in `public/` and `.next/static`
into the zip and the assets bucket's files, wherever it led; it now refuses, naming the link, one that stands for
something outside the app's directory, one that points at nothing and one that loops back into a directory that holds
it. A link that stays inside the app is copied as the file or directory it stands for, never as a link, as before.

**To adopt.** Required only of an app whose `public/` or `.next/static` holds a link out of the app's directory, or a
link to nothing: there `sssb package-server` now fails with `links to … outside the app` (or `is a link to nothing`), and
so does the deploy step that runs it. In a pnpm workspace that includes a link into the app's `node_modules`
(`public/pdf.worker.mjs` to `../node_modules/<package>/…`, say): a package there is itself a link into the workspace's
store, outside the app. Put a copy of the file in `public/` in its place (a script your build runs before `next build`
that copies it from the package, say), or remove the link, and run it again. The previous `out` directory is left as it
was when the command refuses.

**Now deletable.** A pipeline step that checks `public/` for links out of the app before `sssb package-server`.
