---
'@sssb/create': patch
'@sssb/tools': patch
---

### A generated app gives its operators a team of their own, and records a new item on the audit trail

**Kind.** scaffold

**Action.** optional

**What changed.** In the generated seed the one team of the first tenant was also the operator team (`staffOrgSlug`), so
everyone in it, a restricted person too, could manage everything in the tenant, and no rule's denial could be seen there.
The seed now has a `platform` team for the operators, with one operator, and the customer teams are ordinary. The Items
POST now writes an `item.created` audit row in the transaction that adds the item, as the guide asks. `sssb remove-items`
takes the verb, its labels and its namespace out with the rest of Items.

**To adopt.** If your app's `staffOrgSlug` names a team that also does the app's ordinary work, give your operators a team
of their own: add it to the seed (and to your identity provider), move your operators into it, and name it in
`staffOrgSlug` (`src/app-config/abilities.ts`). Its powers stop at its tenant. If you kept Items, or copied its POST for an
entity of your own, write the audit row on the insert's transaction:
`await recordAuditEventIn(db, trx, { orgId, actorUserId: user.id, credential: { kind: 'session', id: null }, action: 'item.created', subjectType: 'Item', subjectId: row.id })`
(`@sssb/kit/db/audit`), add `'item.created'` to `AppAuditAction` (`src/app-config/audit.ts`), label it as
`auditActions.item.created` in every catalog, and list `auditActions` in `APP_NAMESPACES`. If your app still has the generated Items example and you mean to run
`sssb remove-items`, make those Items changes first (or run the command before you upgrade): the new command expects
them, and otherwise refuses, naming the files.

**Now deletable.** A test that uses a made-up team to see a rule refuse someone because the seed's team is the operator
team.
