---
description: Measure what adopting this commit of SSSB costs a coding agent, and file what it finds
argument-hint: '[entity | webhook | page | upgrade] (the feature the adopter agent builds; default: the next in the rotation)'
---

Run an adoption probe of this checkout's `HEAD`: generate a workspace the way an adopter would, let a coding agent that
sees only what an adopter's agent sees build a realistic feature in it, and record what that cost. It finds what no gate
sees: rules an agent cannot find, gates whose message does not say the fix, patterns only the showcase has, and changes
that pass every gate and fail in a deployment. Each run is compared with the last (`docs/adoption-probes/`), so a
release that makes adoption harder is seen like a red gate.

**When:** before each release's integration-to-main pull request (`.changeset/README.md`, "Before a release"), and on
demand after a change to the guide, the generator, the plugin or the starter. It costs about two agent-hours: run the
agents at Opus, and keep the review at Fable, as below.

## 1. Generate the workspace, outside this repository

Use a scratch directory of the session's (never inside a worktree). From this checkout, installed:

```sh
export SSSB_CREATE_UNPUSHED_PIN=1   # packing an unpushed HEAD is the point; no workspace will run on GitHub
for p in kit tools eslint-plugin cdk; do pnpm --dir packages/$p pack --pack-destination <scratch>/tarballs; done
node packages/create/bin/create.js <scratch>/probe --sssb <scratch>/tarballs --name "Field Log" \
    --repo example-org/field-log --owner @example-org/devs
cd <scratch>/probe && git init && pnpm install && pnpm --filter './apps/*' exec playwright install chromium
git add -A && git commit -m "chore: generated workspace" --no-verify
```

Run `pnpm verify` there once, untouched, and record its result and wall time: the baseline every later red is judged
against. Copy the plugin (`plugins/sssb`) to `<scratch>/sssb-plugin`, the commands the adopter's agent may read. For a
second agent, `git clone` the committed workspace into `<scratch>/probe-b` and `pnpm install` it (two workspaces need
different ports: `FIELDLOG_PORT` and `CONTRACT_PG_PORT`).

## 2. Run the adopter agents

Start each as a subagent at Opus, in the background, with the common brief below and one feature brief. Two at once is
enough; keep to the heavy-agent cap.

**The feature** (the argument, else the next one after the last probe's in `docs/adoption-probes/`):

| Brief     | What the product owner asks for                                                                                                |
| --------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `entity`  | A new tenant- and team-scoped record, assignable to a teammate (with a notice), listed newest first, and a nightly job over it |
| `webhook` | A team's endpoint receives a signed event when one of its records changes, and the team can see the deliveries                 |
| `page`    | A new page on an existing entity: its detail with an edit form, for admins only, in both languages                             |
| `upgrade` | The workspace generated from the previous release, upgraded to this commit by the release notes alone                          |

Every probe also runs a **first-day** agent: remove the starter's Items slice, replace the seed world with the product's
own (two customers, three teams), set the welcome copy, and get every gate green.

**The common brief** (paste it, with the paths filled in):

> You are the coding agent an adopter points at their new app. You may read the workspace (`<scratch>/probe`): its
> `CLAUDE.md`, which imports `.claude/sssb-guide.md` and names its topic files, `README.md`, `docs/`, the app and its
> installed packages; and SSSB's plugin commands in `<scratch>/sssb-plugin/commands/` (where an adopter would type
> `/sssb:new-entity <args>`, read `new-entity.md` and follow it). A checkout of SSSB at the same commit is at `<this
checkout>` (read only), standing in for the GitHub links the docs give: log every file you open there. Ignore any SSSB
> maintainer instructions your harness loaded (changesets, the showcase, PRs, mailboxes): only the workspace's
> `CLAUDE.md` and its guide bind you. Commit in the workspace only; never push. Use the ports you are given.
>
> Keep a friction log at `<scratch>/friction-<agent>.md`, appended AS YOU GO, one entry per incident: `### F<n>: title`,
> then step, kind (`lost`, `guessed-wrong`, `gate-message-unhelpful`, `read-internals`, `read-sssb-repo`,
> `context-burn`, `doc-wrong`, `doc-missing`, `tool-broken`, `slow`, `would-ship`, `good`), what happened, evidence
> (file:line, the command, the message), cost, and what would have helped. `would-ship` is a mistake no gate caught that
> would reach users or a deployment. Count `read-internals` for every file under `node_modules/@sssb/*` you opened for
> how to use it (the API index, `dist/api-index.md`, is not internals). Keep a tally at the end: files read in the SSSB
> checkout, kit files read, gate runs with wall time, gate failures and whether each message named the fix. End with a
> summary of at most 40 lines: what you built, each gate's final status, the top five items by cost, the tally.

Also start one review at Fable, read only, of what an adopter's agent loads (the generated `CLAUDE.md`, the guide's core
and topics, the plugin, `docs/adopting.md`): verdict, top problems by cost to an agent, and steps sized S/M/L.

## 3. Record the tally

When the agents report, write `docs/adoption-probes/<YYYY-MM-DD>.md` (a dated record, never edited later): the commit,
the feature brief, how it was run, and this table, beside the previous probe's numbers:

| Measure                                                                  | This probe | Previous |
| ------------------------------------------------------------------------ | ---------- | -------- |
| Untouched workspace's `pnpm verify`                                      |            |          |
| Bytes an agent loads before starting (`CLAUDE.md` with the guide's core) |            |          |
| Files read in SSSB's repository                                          |            |          |
| Kit files read for how to use them                                       |            |          |
| Gate failures whose message named the fix                                |            |          |
| Gate failures whose message did not                                      |            |          |
| `would-ship` items                                                       |            |          |
| Minutes spent on a red that was not the agent's                          |            |          |
| Final gates green                                                        |            |          |

Then the findings, ranked by cost, each with its evidence, and which are new since the previous probe. A measure that
got worse is said first. Add the file to `docs/README.md`'s table.

## 4. File what it found

Each finding that is not already an open issue (search the `adoption-friction` label first) becomes one, by
`/backlog-triage`'s rules: `gh issue create --type Bug|Feature|Task`, a `P0`-`P3` label, one or two `area:*` labels and
`adoption-friction`, with Problem, What we know (the probe's date and numbers), Proposed approach, Open questions and
Done when. A finding that only confirms an open issue is a comment on it, with the new numbers. Issues are public:
write "an adoption probe" and "an adopter's agent", never a person or an adopter.
