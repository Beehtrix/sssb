---
'@sssb/create': minor
---

### Three of the generated app's specs follow its declared storage

**Kind.** scaffold

**Action.** required

**What changed.** Once an app exports the identity seam's `ports` (the entry "The simulated world leaves out every
optional port the app declares `none`, as its deployment does"), the simulated world leaves storage out where
`config/ports.ts` declares it `none`, as every app generated before this release does: no copy of a person's data is
offered, on the server or in the static demo. Three specs every such app copied from the
starter asked for that copy, and now fail: `tests/e2e/profile.spec.ts` ("a person asks for a copy of their data and
downloads it"), `tests/e2e/second-factor-required.spec.ts` (its step-up clicks `your-data-export-request`) and
`tests/demo-static/page-frame.spec.ts` ("a person's ready copy of their data shows in the bell"). The starter's
versions read the declaration from `config/ports.ts`: under storage `none` each copy test is skipped and a test that
no copy is offered runs in its place, and the second-factor spec takes its step-up through asking to be erased.

**To adopt.** Take the three files from the starter at this release (`apps/starter/tests/` in SSSB's repository, at the
release's tag), or make your own copies follow the declaration: `import { ports } from '../../config/ports'`, then
`test.skip(ports.storage === 'none', '…')` in each test that asks for a copy, and walk a step-up through an action your
app offers.
