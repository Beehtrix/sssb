# Recipe: personal data, from the route to an outside tool

An app that keeps personal data owes its people two things: a copy of their data, and erasure. SSSB ships the machinery
(ADR-0016): the inventory every app writes (`apps/<app>/src/app-config/personal-data.ts`), the request service
(`@sssb/kit/server-lib/personal-data`), the tick that carries requests out, the log that replays an erasure after a
backup restore, and the screens. This recipe composes the pieces an app writes itself: the routes, the hook that reaches
what the inventory cannot see (storage objects, an outside tool, something provisioned for a person), and what to check.

It is a recipe, not shipped code, for the reason every recipe is: the pieces SSSB cannot know are your app's. The
person's own routes are shipped code (`@sssb/kit/server-lib/personal-data-handlers`, mounted by the starter), as is the
profile page that shows them; so is the operators' side (`@sssb/kit/server-lib/personal-data-operator-handlers`,
mounted by the showcase).

## 1. The routes

The person's own five routes are one line each, a re-export of a handler SSSB's kit declares:

```ts
// src/app/api/personal-data/erase/route.ts
export { askToBeErasedPOST as POST } from '@sssb/kit/server-lib/personal-data-handlers'
```

Each handler, and every route you write yourself, opens with `withPortErrors(request, …)` (the cross-site guard; the
authorization scan fails a mutating route that does not), signs the person in (`auth.requireUser()`), calls
`authorize(...)` on its own path, and then calls the service. The service functions take an actor the route has already
authorized; none of them decides who may act.

| Route (under `apps/<app>/src/app/api/personal-data`) | Authorizes                                                              | Calls            |
| ---------------------------------------------------- | ----------------------------------------------------------------------- | ---------------- |
| `GET /`                                              | `update` on `User`, the person themselves (a read of their own account) | `selfViewFor`    |
| `POST /export`                                       | `export` on `User`, the person themselves                               | `requestExport`  |
| `GET /export/[id]/download`                          | `download` on the request, read first with `getPersonalDataRequest`     | `downloadExport` |
| `POST /erase`                                        | `erase` on `User`, the person themselves, after the address is typed    | `requestErasure` |
| `POST /requests/[id]/cancel`                         | `cancel` on the request, read first                                     | `cancelRequest`  |

An app with operators mounts their side the same way, from `@sssb/kit/server-lib/personal-data-operator-handlers`:
`approve`, `pause` and `resume`, a list, finding a person by address, starting a copy or an erasure for someone, and
finding an agreement acceptance again by the address a person gives (the guide names each). Not under a fixed org
source, where they refuse everyone.

Four rules the routes keep, each with a test in the kit's `personal-data-handlers.test.ts` (and for the operators', `personal-data-operator-handlers.test.ts`):

- **A copy is the person's alone.** `download` is decided before `manageAll`: an operator may ask for someone's copy and
  never download it. The route reads the request, authorizes `download` with `ownerId` the request's subject, and a
  refusal is answered as a missing copy is (404, the same body), so no id can be probed.
- **Whom a request is about comes from the session, never the body.** The person's own erasure and copy name `user.id`.
- **Where who may act depends on the request** (cancel, pause: its state, whom it is about, who started it), read the
  request first, and answer a missing one and a refusal alike (`NotFoundError`). Where the session alone decides
  (approve, resume: operators), authorize first, so a refusal does not depend on the id.
- **Errors.** `PreconditionFailedError` (a race lost, a second click) is a 409, which `mapPortError`
  (`@sssb/kit/server-lib/route-respond`) maps, for the kit's handlers and for an app's `respond.ts` that calls it;
  `PersonalDataExportUnavailableError` (storage `none`) is a 501, which the kit's `askForCopy` answers for every route that asks for a copy.

A team admin pauses a held erasure of a member of their team, as that team (`by: 'team-admin'` and the admin's active
org); the service checks the person is in it, and the route answers that refusal as a missing request too. The held
notice's link (`NotificationBell`'s `hrefFor`) leads to the page that holds the pause.

## 2. The inventory's hook

The inventory classifies every table. What it cannot see, the `erase` hook (and the `export` hook) reach through the
context it is handed: `db` (inside `db.withTenant(subject.tenantId, …)`), `storage` (null where the app declared storage
`none`), the `subject` (id, addresses, the evidence pseudonym and the unlinked token), the time and the pass.

An `erase` hook is **idempotent** (every run calls it again), writes only inside the tenant, and answers `pending` while
its part is unfinished: the request keeps its place and is resumed after a backoff. Never throw to say "not yet".

`apps/<app>/src/app-config/personal-data.ts` is bundled into client code too: `@sssb/kit/core/abilities` reads its policy, and the
static demo imports it. So the module imports types only, and a hook reaches anything with a runtime (your own ports, an
outside tool's client, a vendor SDK) through `context.app`: what the server-only seam,
`apps/<app>/src/app-config/server.ts`, exports as `appContext`. That module is never bundled for the browser, so it may
import your registry (`export const appContext = { crm }`, with `crm` from `@/adapters`). Never import it in the hook
itself, not even with `await import()`: Next refuses the build, and the static demo inlines the whole server graph
(safeinsights/sssb#885 measured both). SSSB's runner hands every hook `context.app` whenever the seam exports one and
loads; under Vitest it cannot (your registry imports SSSB's, which imports `server-only`), so pass the conformance
suite your fakes, `conformanceSuite({ appDir, appContext: { crm: fakeCrm } })`:

```ts
erase: async (context) => {
    // Storage the person owns: list a prefix, then delete (the port deletes keys, never a prefix).
    const keys = await context.storage?.list(`uploads/${context.subject.tenantId}/${context.subject.userId}/`)
    if (keys?.length) await context.storage?.delete(keys)

    // An outside tool, asked by the address (its own erasure is idempotent, and answers whether it is done). A seam
    // without it is a broken deployment: the throw fails the step, which is retried and, if it keeps failing, reported.
    const crm = context.app?.crm
    if (!crm) throw new Error('the server seam exports no appContext.crm')
    for (const email of context.subject.emails) {
        if ((await crm.forget(email)) === 'pending') return 'pending'
    }
    return 'done'
}
```

Anything an app provisioned for a person in an outside system (a workspace, an account, a license) is torn down here too,
and the hook answers `pending` until the teardown has finished (`docs/recipes/workspace-coder.md`, "Erasure").

## 3. What to check

- `expectPersonErased` (`@sssb/kit/testing`) in the app's own test, over a person with rows in every table the inventory
  lists: it names each column that still holds their id or an address.
- The conformance suite's `personal-data` check: static (every table classified) and dynamic (each seed person erased
  on a throwaway database; the starter's seed holds no Items rows, so give it some).
- The cutover rows `erasure-log-key` and `erasure-restore-drill` (`docs/cutover-checklist.md`): the key that keys the
  erasure log, and a point-in-time restore on staging followed by a tick, which erases again whoever the restore brought
  back.
- Say in the privacy notice how long database backups are kept: erased data stays in them until they age out.
- Under `accountErasure: 'keep'`, erasing a person again after they have come back (the provider kept their account) is
  a new erasure: it holds and notifies again, by design, since what they wrote since is erasable too
  (safeinsights/sssb#396).
