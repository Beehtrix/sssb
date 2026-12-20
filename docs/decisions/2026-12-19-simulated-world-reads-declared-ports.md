# The simulated world reads the app's declared ports through the identity seam

2026-12-19 · `fix/sim-ports-none` · the fake/real divergence review, slice 3

A deployment learns which optional ports the app uses from its switches (`LLM_PROVIDER`, `STORAGE_PROVIDER` and the
rest), which `SssbApp` sets from `params.ports`. The simulated world read nothing: its registry
(`packages/kit/src/adapters/index.ts`) handed out a working fake for storage, email, the model and jobs whatever the app
declared. So a storage-`none` app (the starter) offered a copy of a person's data in `pnpm dev` and in the static demo,
kept an erasure log and ran the personal tokens' restore guard, none of which its deployment has; and mail or a model
call worked in dev and threw deployed. The registry's comments said `storageInUse` and `erasureLog` were null "exactly
where the app declared storage `none`", which held only in real mode. The decision log's entry on the Simulator's LLM
tab (2026-12-18) recorded that the kit's server host could not read `params.ports.llm`.

## How the simulated world learns the declaration

- **The identity seam exports `ports`, from `config/ports.ts`, which `config/params.ts` also holds.** The theme tokens'
  precedent exactly: `config/theme.ts` is `params.ui.theme` and the identity seam's `themeTokens`. The identity seam
  is a seam module every host already resolves (the server, the static demo's Vite build, Vitest), and the kit's
  fakes import it statically, so the registry can read it while it loads, with no cycle. `@sssb/kit/core/app-ports`
  parses it (`declaredPorts()`): an unknown port or choice throws naming it; no export means every port in use, as
  before.
- **Not the server-only seam (`src/app-config/server.ts`).** It may import the registry, so the registry can only load
  it lazily (`../adapters/server-seam.ts`), while `storageInUse` and `erasureLog` are values callers read as they load,
  on a published subpath; making them async would change that surface. And the static demo cannot load it at all,
  while it must follow the same declaration.
- **Not environment variables set from `params` by the Next, Vite and Vitest presets.** Three hosts to keep in step,
  each needing to load the app's TypeScript `config/params.ts` itself, and Next's `env` would inline the values into
  the client bundle anyway.
- **Not `params.ts` imported by the identity seam.** The browser bundle may not import `params`: every parameter would
  ship in it (the theme's reason).

Two declarations could drift, so the conformance suite's new `simulated-ports` check holds `params.ports` and the
seam's `ports` equal (as `theme-tokens` holds the theme), and loads SSSB's actual registry in simulated mode to find
each `none` port absent there (`storageInUse` and `erasureLog` null, and each call through an absent port throwing
`AbsentPortError`). The registry is `server-only` and the suite's `demo-presets` check mocks it for the whole file, so
the check mocks `server-only` for its own import and loads the registry with `vi.importActual`. Both halves were seen
red: the registry made to ignore the declaration, and the starter's seam export removed.

## What `none` means in a simulated world

- **The absent adapter real mode uses.** `AbsentPortError` and the absent ports moved to
  `packages/kit/src/adapters/absent.ts`, mode-neutral, so the simulated side builds them without loading `real/`; the
  deployment's (`real/absent.ts`) names the switch to change, the simulated world's (`adapters/simulated-ports.ts`) the
  app's declaration. One class, so code that tells it apart by `error.name` (the personal-data service's storage cleanup)
  behaves the same in both.
- **Storage `none`:** `storage` is absent, `storageInUse` and `erasureLog` are null, so no copy is offered or made
  (the server answers 501 `export-unavailable`), no erasure is logged or replayed, and the restore guard does not run.
  The static demo's personal-data twin takes `hasStorage` from the same declaration: no copy is offered, and asking
  for one (the person's or an operator's) is refused as `unavailable`, where the server's service refuses it.
- **Email, LLM and jobs `none`:** absent, so a call throws as it will deployed. The simulated job runner hands a
  handler the declared storage, email and model, as a deployment's in-process runner is handed the registry's, and
  sends a job's end notice through the declared email (`adapters/fake/declared.ts`); with jobs `none` the Simulator's
  run-pending runs nothing. The preset replay in the conformance suite takes the declared email too.
- **The seeder keeps the fakes.** A seed is the simulated world's own fixture, which no deployment runs: a seed that
  stores a file or sends mail under a `none` port would otherwise stop the world from booting at all. What it stores
  is out of the app's reach, since the registry hands out the absent port.
- **Not yet followed:** the static demo's mail and jobs twins, inbound mail in the Simulator and the demo, and the
  `personal-data` check's in-memory store (safeinsights/sssb#1070).
- **Inbound email:** no port to leave out. Its switch decides only whether a deployment's webhook verifies, and the
  Simulator hands a composed message to intake directly; unchanged.

## For later readers

The way a simulated world reads a deployment parameter, here and in any slice after it (the audit retention period in
dev, say): put the value in a `config/<name>.ts` that `params.ts` holds and a seam module the kit already reads
exports, parse it in a kit module beside the seam read, and add a conformance check that the two agree. A value only the
server needs, and that nothing must read while the registry loads, may come through the server-only seam instead,
which can import `params.ts` itself.
