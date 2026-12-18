---
'@sssb/kit': patch
---

### Two ticks racing on a team no longer give it a declared schedule twice

**Kind.** none

**Action.** none

**What changed.** When two scheduled ticks gave the same team the same `teamSchedules` kind at once, and the second
looked for the schedule after the first had committed it, the second took it for a row moved to another team or kind
and inserted a second schedule under a fresh id: the team's job then ran twice a period. The tick now adds nothing for
a team that already holds the kind under its id, and takes a fresh id only where that id is held by another team or
kind.

**Now deletable.** A duplicate team schedule a deployment may have gained: two `job_schedules` rows of the same team and
kind, one created by `system:scheduler` under an id that is not derived from the two (keep the older).
