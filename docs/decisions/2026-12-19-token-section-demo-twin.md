# The static demo's twin of the personal API tokens section

2026-12-19 · `feat/token-section-demo-twin` · safeinsights/sssb#986

- **What it is.** `packages/kit/src/demo-static/token-twin.ts` holds the rules as pure functions over rows (mint, list,
  revoke, erase, the copy's rows); `world.ts` keeps the rows in state, as it keeps the people directory's, and appends the
  audit twin's rows; `shell.tsx` renders `PersonalTokensSection` in the profile's `extraSection`, after "Your data", as the
  showcase's server glue does, keyed by person so a Simulator switch starts the section afresh, and given the twin's clock
  (`nowMs`, a new optional prop of the component, from `world.personalTokens.nowMs()`: real time plus the demo's offset,
  the instant the twin's list sorts live tokens from ended ones by and its audit rows are dated by, not the Simulator
  clock's displayed instant, which stands still between advances), so a row's status and its place in the list never
  disagree. `token-twin.ts` imports only the TYPE of the db module, so no database code enters the demo's bundle.
- **The token's text is fake on purpose: `demo-token-<n>-not-real`**, `n` counting the world's mints (reset with the world).
  Never the `sssb_pat_` prefix, never a long hex or base64 secret: a demo page that showed something shaped like a real
  token would be copied into notes and issue trackers as one, and would be flagged by secret scanners in the demo's own
  bundle and in specs. The text is low entropy, readable as fake, and kept nowhere: no row holds it, the audit rows do
  not name it, and the copy leaves it out. Gitleaks (8.30.1, default rules) finds nothing in sample lines holding it, and
  does find a real-format token in a control file.
- **It is opt-in: `DemoShell`'s `personalTokens` option, off by default.** Only an app that mounts the section and the
  `personal-token-handlers` routes on its server shows it in its demo; the starter and a generated app mount neither, so
  theirs shows none (the showcase passes it). A demo that shows what the server does not is a false promise.
- **The step-up applies.** The demo already has a step-up for the comparable actions (invitations, role changes, webhook
  endpoints: `stepUpNeeded(10)` and the shell's dialog), and the server asks one before a mint where the deployment
  requires a second factor. The shell's step-up wrapper is now generic (`steppedUp`, with `granting` over it), and a mint
  goes through it; a revoke does not, as on the server. A refusal of the code rejects the mint, so nothing is made.
- **The caps and the rules are mirrored, and a test holds each mirror to the server.** `DEMO_TOKENS_MAX_LIVE`,
  `DEMO_TOKENS_MAX_DAILY` and `DEMO_TOKEN_MAX_DAYS` are copies (`db/personal-tokens.ts` would bring Kysely and the
  database code into the demo's bundle, and `PERSONAL_TOKEN_MAX_DAYS` lives in `server-lib/personal-tokens.ts`, which
  loads the `server-only` adapter registry), and `token-twin.test.ts` compares them to `PERSONAL_TOKENS_MAX_LIVE`,
  `PERSONAL_TOKENS_MAX_DAILY` and `PERSONAL_TOKEN_MAX_DAYS`. The label rule is copied too (`personalTokenLabel` lives in
  a `server-only` module), and the same test runs both over a list of labels (blank, 100 and 101 characters, astral
  characters, control and format characters, a line separator, non-strings). Each guard was seen to fail when its mirror
  was changed, but for the paragraph separator: no sample holds one, so dropping `\p{Zp}` from the twin's rule passes.
- **Member removal is modelled.** `removeMember` revokes the person's live tokens in the team (reason `member-removed`,
  an expired one left as it is), with one `personal-token.revoked` row each, the manager as actor and detail
  `{ owner, reason }`, as the server's `revokePersonalTokensInTeam` writes.
- **What is not modelled.** The server's other revocations: a person's standing lost in a team (`standing`), a restore
  (`restore`) and a token minted without a second factor, refused and revoked on its use once the deployment requires
  one (`second-factor`). The server's `erasing` refusal (a mint racing an erasure): the demo's erasure runs in one
  step, so there is no moment to refuse in. `late` (the database clock's deadline) has no meaning without a database.
  The list is, as the server's, every team's tokens of the person, each with its team's name, while a mint is in the
  active team.
- **The demo shows no way to use a token.** It has no server, so a token opens nothing and `lastUsedAt` stays null for
  every token. This is the open question of #986: the section's hint names the request header a command-line tool sends,
  which the demo cannot honour. The twin does not simulate a use (a Simulator button that "uses" a token would invent a
  surface the server does not have); revisit if the Simulator grows a caller for it.
- **Erasure and the copy.** An erasure deletes the person's tokens (`erasureOf(...).tokens`), as the server's does, and
  the audit rows naming them keep the pseudonym. The copy's `personalTokens` section lists the person's rows with the
  server's columns (`org_id`, `label`, `created_at`, `expires_at`, `last_used_at`, `revoked_at`, `revoked_reason`), never
  the text.
- **Size.** The section and the twin add about 9.1 KB to each app's demo (showcase 1206267 to 1215318 bytes against
  a budget of 1233000, starter 1010674 to 1019758 against 1070000, measured at the branch's base and head): the starter
  does not pass the option, but the section's code is bundled in both. The showcase has 1.4% headroom left, which its
  check warns about.
