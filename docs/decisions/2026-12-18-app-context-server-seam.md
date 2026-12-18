# Hooks and job handlers reach the app's ports through `context.app`

2026-12-18 · `feat/app-server-context` · safeinsights/sssb#885

safeinsights/sssb#885 asked how a personal-data hook and a job handler reach a port the app owns, given that the guide
told a hook to `await import()` what it needs. The maintainer's answer: measure first, then add `context.app` through
the server-only seam (`src/app-config/server.ts`) only if needed.

- **Measured** (both apps, `int-p2-followups` at b95bc610; the numbers are on safeinsights/sssb#885). A stand-in
  registry, server-only through SSSB's registry, was loaded with `await import()` in the `erase` hook and in a job
  handler:
    - `next build` failed in both apps, with 16 errors. Its import traces run from a client component to the stand-in:
      `frame-glue.tsx` → `@sssb/kit/core/notifications` → the personal-data seam; and in the showcase
      `dashboard-glue.tsx` → `@sssb/kit/core/jobs` → the jobs seam.
    - The static demo inlined both, growing from 995 KB to 52.6 MB (starter) and from 1.19 MB to 52.8 MB (showcase).
    - The starter alone built with the job probe, because none of its client components imports `core/jobs`; an app
      cannot rely on that.

    So the guide's advice was wrong, and safeinsights/sssb#884 is answered with it.

- **The design: a value, typed from the seam.** The seam's optional `appContext` export is any value the app likes
  (`{ crm }`). It is server-only, so it imports the app's registry statically. SSSB loads the seam lazily through one
  loader, `adapters/server-seam.ts`, which now also serves the people directory's rule. Loading lazily keeps the cycle
  away: the seam imports the registry, and the registry builds strategies while it loads.
- **Where it is handed on.** The personal-data runner sets `app` on its hooks' context, loading the seam only for an
  inventory with a hook. Both job runners set it on `JobContext` (`run-in-process.ts`, which the simulated runner also
  uses, and the Simulator's `produceJobArtifact`).
- **A seam that fails to load: jobs run without `app`, erasures and exports fail their step** (review rounds 1 and 2). It first failed
  the step or the job, but then every job and every erasure of an app with a hook failed on a fault of the
  deployment's, most of them never reading `app`, recorded under the wrong step (`subject`) and with the registry's
  raw boot error (a module path, a missing environment) in a job's error, which team admins read. Round 1's fix let
  every run go on without `app`; round 2 showed that an erasure whose hook reads `context.app?.crm` and skips it when
  absent would then finish as done with the outside tool's data still held. So jobs run without it (a handler that
  needs it fails its own job), while an erasure with a hook fails its step with the code `app-context` (an export, at its own `export.hook`), the
  error in the server's log, retried; an erasure that keeps failing is reported as stuck, an export is blocked after five
  attempts (`export.timeout`). The log line is written once per distinct error and consequence, since every job and run asks again, and a job's line
  must not silence the one saying erasures cannot run (claim-check).
- **The conformance suite takes `appContext`** (review round 1). An app's seam imports its registry, and so SSSB's and
  `server-only`, which refuses to load under Vitest: without the option, the `personal-data` check's hooks would get
  no `app`, and one that needs it would fail every seed person's erasure. The runner's deps take the same source
  (`appContext`), which the option feeds; it is asked only for an inventory with a hook. Without the option the check
  hands none, never the seam, which another check's mocks could let load half-built (review round 2).
- **Typing.** The type is `core/app-context.ts`'s `AppContext`, the seam's export type read through a type-only import,
  so the client-bundled modules that name it load nothing. It is `undefined` for a seam that exports none.
- **Optional on both contexts**, like `notify` and `attempt`, so a test that calls a hook or a handler directly need
  not build one. A hook that must have it throws when it is absent, which fails the step, retries it and, if it
  persists, reports it.
- **Rejected:**
    - **A factory** (`appContext()`): nothing asked for per-call construction, and a value is less to explain.
    - **Moving the hooks themselves to the server seam:** it would split the inventory, which `@sssb/kit/core/abilities`
      reads in the browser for its policy.
    - **Making `app` required:** every existing test that builds a context would change, to gain only a non-optional
      read.
- **The fixture's server seam exports one**, so SSSB compiles against a concrete `AppContext`. The four places that hand
  it on are each held by a test, each seen red with its line removed.
- **Docs.**
    - The guide core, its personal-data and jobs topics, and the personal-data and app-owned adapter recipes now say
      `context.app`.
    - The workspace-coder recipe calls `deleteOwner` from its `erase` hook through `context.app`, and drops the queue
      and cron-route workaround its rewrite (safeinsights/sssb#130) used for want of this.
