---
'@sssb/kit': patch
---

### The static demo can show the personal API tokens section

**Kind.** seam

**Action.** optional

**What changed.** `DemoShell` takes a new option, `personalTokens` (off by default), which puts the "Personal API tokens"
section on the static demo's profile, over an in-memory twin of the token store in the demo world: make a token (its text
is shown once, and reads `demo-token-<n>-not-real`), see it listed, revoke it. The twin keeps the server's label and
expiry rules, its caps of 25 live tokens and 50 mints a day, and the `personal-token.created` and `personal-token.revoked`
rows on the activity page, and a mint asks for a recent second factor where the demo requires one. Removing a member in
the demo revokes their live tokens in the team, erasing a person deletes theirs, and their copy of their data lists
them, with the server's columns. The demo has no server, so no token opens anything. `PersonalTokensSection` also takes
an optional `nowMs`, the time a row's status is judged by (the demo passes its twin's clock: real time plus the offset
its Simulator has moved the world on by); left out, nothing changes.

**To adopt.** An app that mounts the section and `@sssb/kit/server-lib/personal-token-handlers` on its server passes
`personalTokens` to its `DemoShell`, so its demo shows what its server does. An app that does not mount them passes
nothing, and its demo shows no section.
