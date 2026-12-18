## What

<!-- one paragraph: what changes and why -->

## Checklist

- [ ] `pnpm verify` green (typecheck, lint, unit, e2e, static demo)
- [ ] A changeset in `.changeset/` if the PR changes what ships to adopters (every `@sssb/*` package's shipped files, today the kit, and `apps/starter`); an empty one if they would see no difference
- [ ] `pnpm test:contract` green if migrations/db code changed
- [ ] New strings in BOTH `messages/en.json` and `messages/es.json`
- [ ] Vendor SDK imports only under `packages/kit/src/adapters/` (lint enforces, but say so if you added one)
- [ ] Anything needing real credentials got a `docs/cutover-checklist.md` row + `AUTHORED — CUTOVER` marker
- [ ] Lessons worth keeping → a file in `docs/build-notes/`; unplanned decisions → a file in `docs/decisions/` (`<yyyy-mm-dd>-<slug>.md`)
