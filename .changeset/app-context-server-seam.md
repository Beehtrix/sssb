---
'@sssb/kit': minor
'@sssb/create': patch
---

### Hooks and job handlers reach the app's own ports through `context.app`

**Kind.** seam

**Action.** optional

**What changed.** The server-only seam (`src/app-config/server.ts`) takes an optional `appContext` export: the app's
own server-side services, such as its ports' registry or an outside tool's client. SSSB hands it to the app's
personal-data hooks (`precheck`, `erase`, `export`: `PersonalDataHookContext.app`) and to its job handlers
(`JobContext.app`), typed from the export itself. A seam that fails to load fails an erasure's step (`app-context`) or an export's (`export.hook`), the error in the
server's log, since a hook must not run without what it erases through; a job runs without `app`, with a warning naming
the error, since most handlers never read it. The
conformance suite takes a matching `appContext` option, which its `personal-data` check hands the app's hooks in place
of the seam, since an app's seam imports its registry and so `server-only`, which refuses to load under Vitest. The simulated and `in-process` job runners set it; under the
`codebuild` runner the app's build harness sets it from the seam, as it sets `notify`. Before this, nothing let a hook
or a handler reach such code. The guide's advice to load it with `await import()` inside the hook was wrong: both seam modules are in the browser's graph, so `next build` fails (for the jobs seam, where a client component
imports `@sssb/kit/core/jobs`), and the static demo inlines the whole server graph
(measured at about 52 MB against budgets near 1 MB, safeinsights/sssb#885). The generated app's `server.ts` comment
names the new export; it exports none.

**To adopt.** If a hook or handler of yours imports server code, with `import()` or otherwise, export that code from
`src/app-config/server.ts` (`export const appContext = { crm }`, importing `crm` from your registry there), and read
it as `context.app?.crm` in the hook or handler. Pass your fakes to the conformance suite,
`conformanceSuite({ appDir, appContext: { crm: fakeCrm } })`; a test that calls a hook or handler directly passes its
own `app`. A `codebuild`
build harness sets `app: appContext` on the context it builds.

**Now deletable.** An `await import()` of your registry or a real adapter inside a personal-data hook or a job handler.
