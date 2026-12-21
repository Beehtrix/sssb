# The doc set

SSSB is maintained by SafeInsights, and it is not SafeInsights-specific. The guard is the universality test in
[development-approach.md](development-approach.md) ("What SSSB ships"): vendor code ships only if essentially every product built on SSSB will use it or it demonstrates a class of
integration SSSB does not yet teach, a component only if it encodes a framework invariant, and
everything else is a recipe.

Three kinds of document live in this repo, and the difference matters because it tells you what to trust.

- **Doctrine** — maintained and binding. Read it before building. If a doctrine doc contradicts the code,
  that is a bug in the doc and it gets fixed.
- **Records** — dated, append-only logs of decisions and lessons. Entries were true when written and are
  never rewritten; later entries supersede earlier ones. Useful; not authoritative about the present.
- **Backlog** — designed-but-unbuilt work, as [GitHub issues](https://github.com/safeinsights/sssb/issues), ranked
  on the [SSSB backlog Project](https://github.com/orgs/safeinsights/projects/6). `.claude/future-tasks/` is the archive from before the move.

A guard enforces the first distinction: `tests/docs/doc-paths.test.ts` fails the build if a doctrine doc
cites a repo path that does not exist. Records are exempt — rewriting a dated entry to match today's tree
would be revisionist — so their paths are corrected opportunistically, never gated. Citations of SSSB's two
reference apps (`apps/showcase`, `apps/starter`) are checked while the app exists and pass in a tree without it,
where they name SSSB's app rather than the reader's (`sssb.docPaths.referenceApps` in the root `package.json`).

## Read this for X

By task. The list under Doctrine is by document.

| You are…                                     | Read first                                                                                                           |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Adding a vendor adapter                      | `docs/development-approach.md`, "What SSSB ships", then [recipes/app-owned-adapter.md](recipes/app-owned-adapter.md) |
| Adding a generic UI component                | the same section's component test, then [recipes/list-kit.md](recipes/list-kit.md) as the worked case                |
| One API client for the server and the demo   | [recipes/one-typed-client.md](recipes/one-typed-client.md): one interface, one hook, one parity test                 |
| Changing your app's page layout              | [recipes/app-layout.md](recipes/app-layout.md): one frame for the server and the static demo                         |
| Adopting SSSB, or upgrading to a new release | [adopting.md](adopting.md), then [adopting-reference.md](adopting-reference.md) for the detail                       |
| Weighing how adoption could be simpler       | [adoption-review-2026-11.md](adoption-review-2026-11.md), a dated assessment with ranked follow-ups                  |
| Working out why a design is the way it is    | [adr/](adr/), then [development-approach.md](development-approach.md)                                                |
| Adding an auth capability                    | [auth-ui-playbook.md](auth-ui-playbook.md)                                                                           |
| Deciding whether SSSB should ship a thing    | [app-coverage-gaps.md](app-coverage-gaps.md)                                                                         |
| Cutting over to real credentials             | [cutover-checklist.md](cutover-checklist.md)                                                                         |
| Running or showing the demo                  | [runbooks/demo.md](runbooks/demo.md)                                                                                 |
| Judging whether a local green covers CI      | [ci-checks.md](ci-checks.md): every CI job, what it runs, and what `pnpm verify` covers of it                        |
| Releasing                                    | `.changeset/README.md`, and [runbooks/release-app.md](runbooks/release-app.md) (setting up the release App)          |
| Looking for what was decided without a plan  | `pnpm decisions [term]`: [decisions/](decisions/), then the frozen [decision-log.md](decision-log.md)                |
| Debugging something that behaves strangely   | `pnpm notes [term]`: [build-notes/](build-notes/), then the frozen [build-notes.md](build-notes.md)                  |
| Looking for designed-but-unbuilt work        | [the issues](https://github.com/safeinsights/sssb/issues)                                                            |

## Doctrine

- [provenance.md](provenance.md) — where SSSB came from, why the framework was extracted rather than
  designed, and what deliberately is not in this repository
- [adopting.md](adopting.md) — the adoption guide: starting a product on SSSB, from generating the workspace to a first
  entity, cutover and upgrading by release, in the order you act
- [adopting-reference.md](adopting-reference.md) — the adoption reference: the generator's options and what it writes,
  what is yours and what is SSSB's, port slots and `sssb add-app`, the seam, doctor and the gates, the scheduled tick,
  cutover, each upgrade step
- [development-approach.md](development-approach.md) — the engineering philosophy: thin slices,
  ports/adapters, hermetic dev, demo mode, what SSSB ships
- [adr/](adr/) — the architecture decisions: 0001–0012 and 0014 Accepted, 0013 Superseded by 0014, 0015 Accepted in
  part. Each body states the decision as it holds
  today; from here an ADR is amended by appending a **dated addendum**, never by editing what it said
- [auth-ui-playbook.md](auth-ui-playbook.md) — the recipe for adding auth capabilities (Clerk anatomy
  re-expressed in Mantine)
- [app-coverage-gaps.md](app-coverage-gaps.md) — the capability triage: what SSSB ships vs defers,
  and the doctrine for deciding the next case
- [recipes/](recipes/) — capabilities SSSB deliberately doesn't ship: vendor integrations
  (e-sign, SMS, web push, per-person cloud workspaces) and generic UI it has no invariant to encode (the list/table kit); copy one
  when an instance needs the capability
- [runbooks/](runbooks/) — [demo.md](runbooks/demo.md), the guided tour of everything the scaffold does,
  [deploy.md](runbooks/deploy.md), the deploy shape, [data-api.md](runbooks/data-api.md), the live proof
  that closes the RDS Data API driver's cutover row, and [release-app.md](runbooks/release-app.md), making the
  GitHub App that SSSB's own release workflow pushes with
- [ci-checks.md](ci-checks.md) — the map of CI's jobs: what each runs, the command that runs it locally, and
  whether `pnpm verify` covers it, held to the workflows by a test
- [cutover-checklist.md](cutover-checklist.md) — SSSB's own list of deferred credential-needing items and
  what unlocks each; a generated workspace gets a checklist of its own

## Records

- [decisions/](decisions/) — unplanned decisions, one file each, `<yyyy-mm-dd>-<slug>.md`; before 2026-12-18 they were
  appended to [decision-log.md](decision-log.md), now frozen. `pnpm decisions [term]` lists both, newest first
- [build-notes/](build-notes/) — hard-won lessons ("wish someone had told me"), one file each, the same way; before
  2026-12-18, [build-notes.md](build-notes.md), now frozen. `pnpm notes [term]` lists both. The most useful record in
  the repo when something behaves strangely
- [releases/](releases/) — one file per release, `v<version>.md`, written by `release.yml`'s `plan` job from the release's
  changesets (`.changeset/README.md`, "Release notes")
- [agent-trials/](agent-trials/) — one tally per `/agent-trial` run, `<date>.md`: what adopting that commit
  cost a coding agent, beside the previous run's numbers

The records name branches, dates and slices from SSSB's own construction. That is what makes them
worth keeping — a lesson without its circumstances is a slogan — but it also means they describe a repo
that has moved on. When a record and a doctrine doc disagree about the present, the doctrine doc wins.
