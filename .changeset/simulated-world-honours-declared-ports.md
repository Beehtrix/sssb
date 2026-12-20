---
'@sssb/kit': minor
'@sssb/create': minor
'@sssb/tools': minor
---

### The simulated world leaves out every optional port the app declares `none`, as its deployment does

**Kind.** seam

**Action.** required

**What changed.** `pnpm dev`, the e2e builds and a hosted demo used to serve a working fake for storage, email, the
model and jobs whatever `params.ports` said, and the static demo offered a copy of a person's data whatever it said, so
an app with storage `none` offered that copy and kept an erasure log in dev that its deployment never would, and mail
or a model call worked in dev and threw deployed. They now read the app's declaration from the identity seam's new
optional `ports` export: a port declared `none` is absent in the server's simulated world (its registry and its job
runner) too, so `storageInUse` and `erasureLog` (`@sssb/kit/adapters/index`) are null for
storage `none`, "Download a copy" is not offered on the server's profile or in the static demo, asking for one answers
501 `export-unavailable` (the demo refuses it the same way), the personal tokens' restore guard does not run, and a call
through an absent port throws an error named `AbsentPortError` (the class is not published: tell it apart by
`error.name`), naming the declaration. A new conformance check, `simulated-ports`,
holds `params.ports` and the seam's `ports` equal and finds each `none` port absent in SSSB's registry in simulated mode.
With no `ports` export, and no `none` in `params.ports`, nothing changes: every port is in use, as before. `sssb doctor`
reads the storage declaration from `config/ports.ts` where the app has one, else from `config/params.ts` as before.

**To adopt.** Move your `params.ports` object into `config/ports.ts` as `export const ports = { … }`, then in
`config/params.ts` import it (`import { ports } from './ports'`) and write `ports,` in its place, and in
`src/app-config/identity.ts` add `export { ports } from '../../config/ports'` (as `themeTokens` comes from
`config/theme.ts`, so the browser bundle never imports `params`). If your app declares a port `none` and its own dev
flows or e2e specs used it (a person's copy of their data under storage `none`, say), they now see what the deployment
does: make them follow the declaration, or declare the port in use.

The generated app declares storage `none`, so in an app generated before this release three of its own specs fail
once the `ports` export is in: the scaffold entry "Three of the generated app's specs follow its declared storage"
names them and says what to change.
