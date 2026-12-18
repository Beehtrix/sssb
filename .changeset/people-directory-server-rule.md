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

**To adopt.** Add `src/app-config/server.ts` holding `export {}`: until you do, the app does not build, since the kit
imports `@sssb/app-config/server`. To name admins your deployment configures, export the rule from it, with
`PeopleDirectoryRule` from `@sssb/kit/core/people-directory` and a list of your admins' user ids that you add to
`config/params.ts` (here `directoryAdmins`, a key you add to `params`):

```ts
// src/app-config/server.ts
import type { PeopleDirectoryRule } from '@sssb/kit/core/people-directory'
import { params } from '../../config/params'

const directoryAdmins: readonly string[] = params.directoryAdmins
export const peopleDirectoryRecords: PeopleDirectoryRule = (person) => directoryAdmins.includes(person.userId)
```

(`params` is `as const`, so its list is a tuple of literals; the `readonly string[]` lets `includes` take any id.)

**Now deletable.** A row of your own written on an admin's first action only so that `peopleDirectoryRecords` on the
abilities seam would admit them.
