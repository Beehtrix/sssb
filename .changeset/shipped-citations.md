---
'@sssb/kit': patch
'@sssb/tools': patch
'@sssb/create': patch
'@sssb/cdk': patch
'@sssb/eslint-plugin': patch
---

### SSSB's packages cite nothing a workspace cannot open

**Kind.** none

**Action.** none

**What changed.** What the packages ship and print no longer sends you to a document your workspace does not have:

- each `@sssb/*` package's `description` cites no ADR;
- the kit's `ports/` and `adapters/` READMEs cite SSSB's guide;
- the SMS comments link to SSSB's SMS recipe on GitHub;
- `sssb remove-items`, when it refuses, links to the adopting reference at your release's tag, where it used to name a
  path in SSSB's repository.
