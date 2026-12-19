---
'@sssb/kit': patch
---

### The static demo's profile shows the personal API tokens section

**Kind.** none

**Action.** none

**What changed.** The `file://` static demo's profile now shows the "Personal API tokens" section the server's profile
shows, over an in-memory twin of the token store in the demo world: make a token (its text is shown once, and reads
`demo-token-<n>-not-real`), see it listed, revoke it. The twin keeps the server's label and expiry rules, its caps of 25
live tokens and 50 mints a day, and the `personal-token.created` and `personal-token.revoked` rows on the activity
page, and a mint asks for a recent second factor where the demo requires one. Erasing a person in the demo deletes
their tokens, and their copy of their data lists them, with the server's columns. The demo has no server, so no token
opens anything. An app that renders SSSB's profile through `DemoShell` shows the section with no change of its own.
