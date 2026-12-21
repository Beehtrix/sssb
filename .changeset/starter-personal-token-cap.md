---
'@sssb/create': patch
---

### The generated app declares its personal token cap

**Kind.** scaffold

**Action.** optional

**What changed.** The generated app keeps `config/personal-tokens.ts` (SSSB's own cap of 25, refused past it), holds it
in `config/params.ts` as `params.auth.personalTokens`, and exports it from `src/app-config/identity.ts` as
`personalTokens`, which every mint and the static demo read.

**To adopt.** Nothing, to keep SSSB's own cap. To set one, take the three changes from the starter at this release
(`apps/starter/config/personal-tokens.ts`, new, into `apps/<app>/config/`, and the `personalTokens` lines of
`apps/starter/config/params.ts` and `apps/starter/src/app-config/identity.ts`), then set your values (the entry "A
deployment cap on a person's live personal API tokens, and revoking them on your own transaction").
