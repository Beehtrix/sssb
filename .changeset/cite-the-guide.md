---
'@sssb/eslint-plugin': patch
'@sssb/create': patch
'@sssb/tools': patch
'@sssb/kit': patch
---

### Fence messages and the generated app cite SSSB's guide, not documents a workspace does not have

**Kind.** none

**Action.** none

**What changed.** Every `sssb/*` finding an app can meet now ends with the guide topic or section that holds its
rule, such as ``(SSSB's guide, topic `data`)``, and cites no ADR, no spike, and neither SSSB's own `CLAUDE.md`,
`CONTRIBUTING.md` nor any recipe under its `docs/`. None of those is in a workspace, and an agent reading the message
could follow none of them. Copy written into JSX (`sssb/no-jsx-literals`) now also says where it goes: the app's
catalog, rendered with next-intl's `t()`. The generated app's comments, the generated `pnpm-workspace.yaml` and the
cutover checklist rows (`auth-erasure`, `erasure-log-key`, `erasure-restore-drill`) cite the guide in the same way, or
nothing where the comment already explains itself. `sssb remove-items` writes none into the app, and neither do
`sssb doctor`, `sssb pin`, `sssb guide`, the authorization check's failures (`authz-mutations`), the RLS coverage check
or the server's warning when storage is `none`.
