---
'@sssb/kit': minor
---

### The audit list offers SSSB's own writers in its "Who" filter, and an unlabelled writer reads "System"

**Kind.** seam

**Action.** required

**What changed.** The list's actor filter, now labelled "Who", offers SSSB's own writers who acted in the team
(`system:scheduler` as "The scheduler", "Webhook delivery", "Inbound email" and the rest) after the people, and filters
by one: `parseAuditListQuery` takes `actor=system:<name>`, and `loadAuditPage` accepts a writer the framework's catalog
names (`auditTrail.systemActors.<name>`) who acted in the team. So `listAuditActorIds` (`@sssb/kit/db/audit-list`) now
returns those writers' `system:` ids among its candidates, and `auditActorActsIn` answers for them; an erased person's
pseudonym and a machine's id are still never either. `auditActorOptions(ids, actors, translator)` and
`auditSystemWriters(translator)` from `@sssb/kit/core/audit-list` build the same options for a surface of your own. A
`system:` row whose writer has no label, or whose name is malformed, reads "System" (`auditTrail.actor.system`, which
read "The app" before).

**To adopt.** Nothing, for SSSB's list. Code of your own that calls `listAuditActorIds` now gets `system:<name>` ids
among the people, counted in its `limit`, and must not hand them on as people (to `loadPeopleNames`, say, or a lookup
by user id): keep only the ids that do not start with `system:`, or build the filter's options with
`auditActorOptions(ids, actors, translator)` (`@sssb/kit/core/audit-list`), which labels both.
