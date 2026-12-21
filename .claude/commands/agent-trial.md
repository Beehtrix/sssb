---
description: Measure what adopting this commit of SSSB costs a coding agent, and file what it finds
argument-hint: '[entity | webhook | page | upgrade] (the feature the adopter agent builds; default: the next in the rotation)'
---

Run an agent trial of this checkout's `HEAD`: generate a workspace the way an adopter would, let a coding agent that
sees only what an adopter's agent sees build a realistic feature in it, and record what that cost. It finds what no gate
sees: rules an agent cannot find, gates whose message does not say the fix, patterns only the showcase has, and changes
that pass every gate and fail in a deployment. Each run is compared with the last (`docs/agent-trials/`), so a
release that makes adoption harder is seen like a red gate.

**When:** before the integration-to-main pull request of each **minor** release (`.changeset/README.md`, "Before a
release"), never a patch release: `pnpm release:check` on the branch's head prints each package's move
(`@sssb/kit: 0.37.0 -> 0.38.0 (minor)`), and the trial runs when that says `minor`. A run costs up to about two agent-hours of Opus, releases have come about daily,
and a minor release is the one that changes what adopters see (a breaking change is a minor on 0.x), so a patch's
trial would mostly measure the same commit again. Also on demand after a change to the guide, the generator, the
plugin or the starter. Run the agents at Opus, and keep the review at Fable, as below.

## 1. Generate the workspace, outside this repository

Start from a clean checkout (`git status --porcelain` prints nothing): the kit's packing stamps `HEAD`, and a dirty tree
would be tried and recorded as it. Use a scratch directory of the session's (never inside a worktree). From this
checkout, installed:

```sh
export SSSB_CREATE_UNPUSHED_PIN=1   # lets the kit's prepack stamp a HEAD no remote branch holds yet
for p in kit tools eslint-plugin cdk; do pnpm --dir packages/$p pack --pack-destination <scratch>/tarballs; done
node packages/create/bin/create.js <scratch>/fieldlog --sssb <scratch>/tarballs --name "Field Log" \
    --repo example-org/field-log --owner @example-org/devs
cd <scratch>/fieldlog && git init && pnpm install && pnpm --filter './apps/*' exec playwright install chromium
git add -A && git commit -m "chore: generated workspace" --no-verify
```

The directory names the app's slug, `fieldlog`, so its port slot is `fieldlog` (`sssb.port` in the app's `package.json`) and its override `FIELDLOG_PORT`. Run `pnpm verify` there once, untouched, and record its
result and wall time: the baseline every later red is judged against. Copy the plugin (`plugins/sssb`) to
`<scratch>/sssb-plugin`. For a second agent, `git clone` the committed workspace into `<scratch>/fieldlog-b` and
`pnpm install` it; a clone is not a linked worktree, so give each its own ports: `FIELDLOG_PORT=3710` and
`CONTRACT_PG_PORT=5450` for the first, `3720` and `5460` for the second.

**For the `upgrade` brief**, generate instead from the previous release (`pnpm create @sssb@<previous> fieldlog` with the
same options), commit it, and write the notes the adopter will upgrade by: `pnpm release:notes --version <next>`, which
prints the pending changesets' notes and their "Upgrading to this release" steps (`.changeset/README.md`, "Release
notes"). The agent then moves the workspace's `@sssb/*` dependencies to the tarballs in `<scratch>/tarballs` and follows
those notes alone.

## 2. Run the adopter agents

Start each adopter agent as **its own Claude Code session whose working directory is its workspace**, at Opus, with the
plugin loaded from the copy (`claude --model opus --plugin-dir <scratch>/sssb-plugin`, from `<scratch>/fieldlog`), and
the common brief below and one feature brief as its first message. Not as a subagent of this session: a subagent loads
this repository's maintainer `CLAUDE.md` and its shell returns here between commands, so it would neither see only what
an adopter's agent sees nor measure whether the plugin's commands are found. At most two heavy agents at once.

The way to start them that leaves a transcript to count is headless, from a shell, one per workspace, with the
workspace's ports exported and the output stamped as it arrives:

```sh
cd <scratch>/fieldlog && export FIELDLOG_PORT=3710 CONTRACT_PG_PORT=5450
claude -p --model opus --permission-mode auto --plugin-dir <scratch>/sssb-plugin --add-dir <scratch>/sssb-repo \
    --output-format stream-json --verbose "$(cat <scratch>/prompt-first-day.txt)" \
  | perl -MTime::HiRes=time -ne '$|=1; chomp; next unless length; printf "{\"receivedAt\":%.3f,\"event\":%s}\n", time, $_' \
  > <scratch>/transcript-first-day.jsonl
```

`<scratch>/sssb-repo` is a read-only copy of this commit (`git archive HEAD | tar -x -C <scratch>/sssb-repo`, then
`chmod -R a-w`), the checkout the brief points at. Check `claude auth status` first: a desktop app's sessions are signed
in by the app, not by the CLI's own login, so on a machine where `claude auth status` says `"loggedIn": false` every
headless run ends within seconds, before any work, with "OAuth session expired". Without it, start each as an interactive session in its workspace from your own turn (the desktop
app's New session, or `claude` in a terminal there); its transcript is then the session's own,
`~/.claude/projects/<the workspace's path, slashes as dashes>/<session id>.jsonl`, which the tally reads the same way. The
desktop app lets a session start another session only on a turn its person began, so a session working on another
session's task (a manager's child) cannot start these: its manager can, on a turn of the maintainer's.

**The feature** (the argument, else the next one after the last trial's in `docs/agent-trials/`):

| Brief     | What the product owner asks for                                                                                                |
| --------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `entity`  | A new tenant- and team-scoped record, assignable to a teammate (with a notice), listed newest first, and a nightly job over it |
| `webhook` | A team's endpoint receives a signed event when one of its records changes, and the team can see the deliveries                 |
| `page`    | A new page on an existing entity: its detail with an edit form, for admins only, in both languages                             |
| `upgrade` | The workspace generated from the previous release, upgraded to this commit by the release notes alone                          |

Every trial also runs a **first-day** agent: remove the starter's Items slice, replace the seed world with the product's
own (two customers, three teams), set the welcome copy, and get every gate green.

**The common brief** (paste it, with the paths filled in):

> You are the coding agent an adopter points at their new app, `<scratch>/fieldlog`. What binds you is its `CLAUDE.md`,
> which imports `.claude/sssb-guide.md` (SSSB's app guide, whose core names the topic files beside it), its
> `README.md` and `docs/`; you may read the app and its installed packages, and use SSSB's plugin commands
> (`/sssb:new-entity` and the rest) if you find them. Where the docs link SSSB's repository on GitHub, read it in the
> checkout at `<scratch>/sssb-repo` (read only), and log every file you open there. Commit in the workspace only; never
> push. Use the ports you are given.
>
> Keep a friction log at `.git/trial-friction.md` in the workspace, appended AS YOU GO, one entry per incident: `### F<n>: title`,
> then step, kind (`lost`, `guessed-wrong`, `gate-message-unhelpful`, `read-internals`, `read-sssb-repo`,
> `context-burn`, `doc-wrong`, `doc-missing`, `tool-broken`, `slow`, `would-ship`, `good`), what happened, evidence
> (file:line, the command, the message), cost, and what would have helped. Cite a path relative to the workspace or to
> SSSB's repository, never an absolute path on this machine. `would-ship` is a mistake no gate caught that would reach
> users or a deployment. Count `read-internals` for every file under `node_modules/@sssb/*` you opened for how to use it
> (the API index, `dist/api-index.md`, is not internals). Keep a tally at the end: files read in the SSSB checkout, kit
> files read, gate runs with wall time, gate failures and whether each message named the fix. End with a summary of at
> most 40 lines: what you built, each gate's final status, the top five items by cost, the tally.

The log sits inside the workspace's `.git`, so it is never committed, the agent need not write outside its folder, and
neither the workspace's Prettier nor its ESLint reads it: a log at the workspace's root failed `pnpm verify`'s lint in the
2026-12-20 trial, `.git/info/exclude` notwithstanding.

Also start one review at Fable, read only (a subagent of this session is fine for it), of what an adopter's agent loads (the generated `CLAUDE.md`, the guide's core
and topics, the plugin, `docs/adopting.md`): verdict, top problems by cost to an agent, and steps sized S/M/L.

## 3. Record the tally

When the agents report, count what each did from its transcript, not from its own log:

```sh
node scripts/trial-tally.mjs --workspace <scratch>/fieldlog --sssb <scratch>/sssb-repo <scratch>/transcript-first-day.jsonl
```

It lists the files read in SSSB's repository and in the installed `@sssb/*` packages (the API index apart), every gate
run with its wall time and whether it failed, the plugin commands used, and a headless run's turns, minutes and cost.
Those are the table's measured rows, once you have read its lists: a file read through the shell is found by reading the
command the way the shell would, which a variable it cannot know, a `bash -c` or a path only an `echo` names can still
fool, so strike what is not a read and add what the agent's log names and the list does not. A gate sent to the
background shows no outcome there; take it from the agent's log. Whether a failure's message named the fix, what would
ship and whose red it was are judged from the friction logs, each read against the transcript.

Then write `docs/agent-trials/<YYYY-MM-DD>.md` (a dated record, never edited later): the commit, the feature brief,
how it was run, and this table. The previous column is the newest earlier record's column for its own run (headed
"This trial"; "This probe" in 2026-12-17's and "This probe (sessions)" in 2026-12-20's), copied as it stands, so each record holds the comparison it
was judged by:

| Measure                                                                  | This trial | Previous |
| ------------------------------------------------------------------------ | ---------- | -------- |
| Untouched workspace's `pnpm verify`                                      |            |          |
| Bytes an agent loads before starting (`CLAUDE.md` with the guide's core) |            |          |
| Files read in SSSB's repository                                          |            |          |
| Kit files read for how to use them, under `node_modules/@sssb`           |            |          |
| Gate failures whose message named the fix                                |            |          |
| Gate failures whose message did not                                      |            |          |
| `would-ship` items                                                       |            |          |
| Minutes spent on a red that was not the agent's                          |            |          |
| Final gates green                                                        |            |          |
| Plugin commands the agents used                                          |            |          |
| Agent time (and cost, for a headless run)                                |            |          |

Then the findings, ranked by cost, each with its evidence, and which are new since the previous trial. A measure that
got worse is said first. (`docs/README.md` lists the directory, not each record.)

## 4. File what it found

Each finding that is not already an open issue (search the `adoption-friction` label first) becomes one, by
`/backlog-triage`'s rules: `gh issue create --type Bug|Feature|Task`, a `P0`-`P3` label, one or two `area:*` labels and
`adoption-friction`, with Problem, What we know (the trial's date and numbers), Proposed approach, Open questions and
Done when. A finding that only confirms an open issue is a comment on it, with the new numbers. Issues are public:
write "an agent trial" and "an adopter's agent", never a person or an adopter, and cite paths relative to a
repository, never a local one.
