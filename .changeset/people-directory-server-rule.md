---
'@sssb/kit': minor
'@sssb/create': minor
'@sssb/tools': minor
---

### A server-only seam module, and the people directory's rule on it

**Kind.** seam

**Action.** required

**What changed.** SSSB reads a new seam module, `src/app-config/server.ts` (`@sssb/app-config/server`), which nothing
the browser bundles imports, so it may import `config/params.ts`. Under a fixed org source the people directory asks
its optional `peopleDirectoryRecords` beside the abilities seam's, and records a person either admits with `true`: an
admin your deployment's parameters name is recorded at their first sighting. A person no rule admitted is asked again
five minutes later, not an hour.

**To adopt.** Add `src/app-config/server.ts` holding `export {}` (the conformance suite's `seam-map` check names it
until you do). To name admins your deployment configures, export the rule from it:
`export const peopleDirectoryRecords: PeopleDirectoryRule = (person) => params.admins.includes(person.userId)`, with
`PeopleDirectoryRule` from `@sssb/kit/core/people-directory` and your admins' user ids in `config/params.ts`.

**Now deletable.** A row of your own written on an admin's first action only so that `peopleDirectoryRecords` on the
abilities seam would admit them.
