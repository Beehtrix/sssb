# SSSB app guide: Personal data

Read this before adding a table, a column that names a person, storage objects, or anything about erasing or exporting a person's data. It is one of the topics of SSSB's app guide, whose core (the `sssb-guide.md` your `CLAUDE.md` imports; `guide.md` in `@sssb/kit`) holds the rules every change keeps.

- `src/app-config/personal-data.ts` is the app's personal-data inventory (`AppPersonalData` from
  `@sssb/kit/core/personal-data`), and it is required. Every table the app's migrations create is in exactly one of
  `tables` (it names a person), `noPersonalData`, or `covers` (the app's `erase` hook takes care of it). Classify a new
  table in the change that creates it; the conformance suite's `personal-data` check fails one that is not. The module is
  bundled into client code too (`@sssb/kit/core/abilities` reads its policy, and the static demo imports it), so it
  imports types only, and a hook reaches anything with a runtime (the app's own ports, an outside tool's client)
  through `context.app`: what the server-only seam, `src/app-config/server.ts`, exports as `appContext`
  (`export const appContext = { crm }`, importing your registry there), which SSSB's runner hands every hook. Never
  import it in the hook, not even with `await import()`: Next refuses the build (the module is in the browser's graph),
  and the static demo inlines the whole server graph (measured at about 52 MB against a budget near 1 MB). A seam that fails to load fails the erasure's step (`app-context`) or the export's (`export.hook`), with the
  error in the server's log, so no hook runs without it: the step is retried, an erasure that keeps failing is reported
  as stuck, and an export is blocked after five attempts. Under Vitest your seam cannot load (your registry imports SSSB's, which imports `server-only`): give
  the conformance suite your fakes, `conformanceSuite({ appDir, appContext: { crm: fakeCrm } })`, and a test that
  calls a hook passes its own `app`.
- An entry says which columns name the person (`match`: `id` or `email`), what each column of a kept row becomes
  (`erase`: `pseudonym`, which the operator can find again, for evidence; `unlinked`, a token the key and the erasure
  log alone never lead back to; `blank`; `null`), whether the rows are kept or deleted (`rows`), and what goes into the person's copy of their data
  (`export`, required: a section and an explicit column list, never a secret). Keep records and cut the person out of them; delete only rows that
  are purely the person's own. "Unlinked" does not mean unjoinable inside the database: an audit row whose actor is the
  pseudonym and whose subject is a record can be joined to that record's unlinked column. That is the cost of keeping
  an evidence trail of what the person did; one token per person keeps the counting a coarse record needs.
- With more than one `match` column, a row is the person's when any of them names them. A `match` column that `erase`
  lists is rewritten only where it names the person: another person's id or address in it stays. An `erase` column that
  is not a `match` column is rewritten on every such row, and `rows: 'delete'` deletes every such row. So a row that
  names two people (a creator and an assignee, both `match` columns) keeps the other one's id under `erase` and is lost
  to both under `delete`: keep such rows. A generated eraser does the same.
- The framework carries the entries out as `app_user` inside `withTenant`, so `app_user` needs the UPDATE on every
  `erase` column, or the DELETE. A table that refuses those by design (append-only) gets an eraser that its migration
  generates with `createPersonEraser` (`@sssb/kit/db/person-eraser`) from the same spec, proved with
  `provePersonEraser` in `src/app-config/db/rls-proofs.ts`, and its entry says `eraser: 'generated'`.
- Storage objects, outside tools and anything provisioned for the person belong to the `erase` hook. It is idempotent,
  since every run calls it again, and answers `pending` while its part is unfinished. `precheck` answers "not yet" with
  a reason code (the person still owns live content, say) and never writes.
- The policy has no defaults: `selfErase` (`immediate`; `request`, for an operator's approval; or `none`), `holdDays`,
  `notifyDuringHold` and `selfExport`. A route starts and moves requests through `@sssb/kit/server-lib/personal-data`
  after authorizing: `authorize(user, orgId, 'erase', { type: 'User', ownerId: user.id })` for the person's own
  request, passed on with `by: 'self'`, and the `PersonalDataRequest` subject for approving, pausing, resuming and
  cancelling. Only the tenant's operators may do those, but for a team admin's pause during the hold (never of their
  own erasure) and the person's cancel of a request they started, while it is `requested` or `held`. The service
  refuses anyone pausing their own erasure, and checks a team admin's pause itself; who may cancel is the ability
  check's alone. The scheduled tick does the erasing, so a request moves on only where something ticks. Once an erasure
  runs, it deletes the notices its hold sent (`personal-data.erasure-held`), from every inbox. An erasure that has been
  tried five times without finishing, its last run failing at a step, or that has waited a day for the replay after a
  backup restore, is still retried, and its next run tells the tenant's operators once (`personal-data.erasure-stuck`, naming the
  request and the failing step's code), records `personal-data.erasure-stuck` (with how many were told), and logs a warning
  on every run after one of its failures while it stays stuck: alert on that line to be paged: `SssbApp` does (its `alerts`), and an app deploying otherwise builds the alarm from `@sssb/kit/core/log-terms` (`erasureStuck`), never from the line's wording. Nobody can turn
  the notice off: the preferences grid does not offer it, and a route of yours that stores a person's preferences
  answers 400 for it (`isMandatoryNotificationKind`, `@sssb/kit/core/notifications`). Under a fixed org source there
  are no operators, so only the event and the warning say it. An operator's approval of a person's own request, or start
  of one the person asked for, records `personal-data.erasure-approved`, naming them, with the move to `held`, whether
  or not the hold's notices then go out: SSSB owns that verb, so an app's audit verbs do not use it.
- Copies of people's data are stored under `personal-data/` in the app's bucket. `SssbApp` gives its bucket a lifecycle
  rule that expires them after 8 days, which removes a copy a database restore left without its row; a bucket you bring
  yourself needs the same rule on that prefix, and none on `personal-data-log/`, the erasure log.
- Under a fixed org source there are no team admins and no operators: the app's own admins start and approve requests
  through the app's own route, authorizing on a subject of the app's own. Don't mount SSSB's operators' handlers
  (below) there: they refuse everyone.
- Every finished erasure is logged in storage, keyed with `ERASURE_LOG_KEY` and holding nothing in the clear, and the
  scheduled tick replays the log after a database restore: whoever the restore brought back is erased again, under the
  same pseudonym. Keep the key for as long as the log: an erasure logged under a lost or rotated key is never replayed.
  The replay keeps its progress between ticks, so a large tenant's finishes over several. It reads each table the
  inventory lists by its `id` primary key, as the generated app's first migration has one: give every listed table that
  key alone, since any other is read by its values, slowly on a large table. With storage `none` no log is kept, so a
  restore brings erased people back for good. Erased data also stays in database backups until they age out: the app's
  privacy notice says how long backups are kept. The key is the server's alone: a job handler never reads or writes the
  log, so a CodeBuild job build (one the runner handed a `JOB_COMPLETION_TOKEN`, under the `codebuild` jobs runner)
  boots SSSB's registry without it, and without `WEBHOOK_SECRET`. Grant the build neither.
- To show a person a disputed agreement acceptance after their erasure, an operator's route (authorized with
  `manageAll`) passes the address they give to `findErasedPseudonyms` from `@sssb/kit/server-lib/personal-data`, with
  `erasureLog` from `@sssb/kit/adapters/index`; the acceptances kept under each pseudonym it returns are theirs. SSSB's
  `findAcceptancesPOST` (below) does this, authorizing `read` on a `PersonalDataRequest`, which only operators hold.
- A person's copy of their data is built from the same inventory: each entry's `export` columns of the rows that name
  them, filed under its `section`, plus whatever the `export` hook returns (`sections`, and `files` under `files/`).
  List columns, never `*`, and never a secret: a password or its hash, a token or its hash, an API key, a signing
  secret, a sealed or encrypted value, or a URL that carries one. The hook follows the same rule for what it reads
  from storage or another system. Give each section a title and a description in both catalogs under the app's
  `personalDataSections` namespace (`personalDataSections.<section>.title`); the copy's `README.html` shows them in the
  person's language where the deployment knows it, else in the default locale (a real deployment does not know it). A
  copy is built only where the app uses storage.
- A route asks for a copy with `requestExport` after `authorize(user, orgId, 'export', { type: 'User', ownerId })`,
  `ownerId` being the person whose copy it is: `user.id` for the person's own (`by: 'self'`), anyone's for an operator
  (`by: 'operator'`). It hands out a copy with `downloadExport` only after
  `authorize(user, orgId, 'download', { type: 'PersonalDataRequest', ownerId: request.subjectUserId })`, `request` being
  the export read with `getPersonalDataRequest` (`@sssb/kit/db/personal-data`); that admits the person alone, never an
  operator. The service gives every other caller of `downloadExport` the same not-found answer. The scheduled tick
  makes the copy, tells the person, and deletes it seven days later. Before it makes one, an export's run replays the
  tenant's erasure log, so whoever a database restore brought back is being erased again first; while that log cannot
  be replayed in full, no copy is made in the tenant (the export waits, its `last_error` `export.replay`). While an
  erasure of the person is running or settling, no copy is made or handed out, and a made one is deleted; during the
  erasure's hold the person keeps the copy they asked for before it.
- The app owes its people the surfaces. The generated app has them: each `route.ts` under `src/app/api/personal-data/`
  is one line that re-exports a handler from `@sssb/kit/server-lib/personal-data-handlers` (`route.ts` reads the
  person's own view, `ownDataGET`; `export/route.ts` asks for a copy, `askForOwnCopyPOST`;
  `export/[id]/download/route.ts` sends them to it, `downloadOwnCopyGET`; `erase/route.ts` asks for erasure with the
  address typed in full, `askToBeErasedPOST`; `requests/[id]/cancel/route.ts` cancels one they started,
  `cancelErasurePOST`), and the profile page (`src/app/[locale]/(protected)/profile/`) shows `YourDataSection` from
  `@sssb/kit/components/personal-data/your-data-section`, which follows the policy. Each handler opens with the
  cross-site guard, authorizes on its own path, then calls the service, and answers 409 for a lost race and 501 where
  the app keeps no storage. Your own rules go in the inventory's `precheck` and `erase` hook, not in the route: a route
  whose body you change is yours, and then you keep its rules yourself. A route of your own that acts on a request
  reads it first where who may act depends on it, and answers a request that does not exist, one the person may not
  act on and one that belongs to someone else alike (404), so no id can be probed. A route's `authorize` is the whole
  check wherever the service does not look at the actor (`cancelRequest`). The operators' side is the kit's too, one
  re-export each from `@sssb/kit/server-lib/personal-data-operator-handlers`, for an app with operators to mount:
  `openRequestsGET` (the list), `findPersonPOST`, `approveErasurePOST`, `resumeErasurePOST`, `copyForPersonPOST`,
  `eraseForPersonPOST`, `findAcceptancesPOST`, and `pauseErasurePOST` and `heldNoticeGET`, which a team admin may use
  too, from a held notice. Mount them under `src/app/api/personal-data/` (`requests/`, `requests/[id]/`, `find/`,
  `people/`, `acceptances/`, the id segment named `[id]`) and show `PersonalDataRequestsScreen` and
  `PersonalDataHeldNoticeScreen` (reached from the notice by `NotificationBell`'s `hrefFor`) from your own pages.
  SSSB's demonstration app mounts them; the generated app does not.
- An operator erases a person the identity provider does not hold (an invitee who never signed up, an outside sender
  of inbound mail) with `eraseWithoutAccountPOST`, mounted at
  `people/erase-without-account/` beside the others: by the person's address (never an id, which the erasers would
  match against records as well as people), with a reason from `PERSONAL_DATA_NO_ACCOUNT_REASONS`
  (`@sssb/kit/core/personal-data-view`), which the request's first event records. Pass the screen
  `onRequestEraseWithoutAccount` and it offers this when a search finds nobody. It is refused (409) where the provider
  holds the person, or another person's open erasure holds the address: erase them by their account. The erasure runs
  as any other, held first, but asks the provider nothing about a person it does not hold beyond revoking their
  address's invitations; if someone comes to hold the address before it starts erasing, it is blocked (`account-exists`) for
  an operator to cancel (an erasure the replay after a backup restore resumes is not: it erases the restored rows by the
  logged address). Whether the address is the person's who asked is for the operator to establish first, outside
  the app; only operators may do this, never a team admin. It is not for an account deleted at the provider directly:
  by address it leaves everything the account's id keys (its directory row, notices, audit actor, acceptances, your
  `match: 'id'` rows) while the request reads `done`.
  The copy's ready email links to `/<locale>/profile` (`personalDataPagePath`), and carries no
  link where the server has no `PUBLIC_ORIGIN`: set it. The scheduled tick makes the copy and runs the erasure, so a
  deployment with no tick answers requests and never carries them out. SSSB's recipe on personal data, in its
  repository, composes the routes, the hook and an outside tool.
- A person's display time zone, like their locale, is kept on their account with the identity provider: an erasure
  that keeps the account keeps it, and their copy of their data leaves it out. An IANA zone is a coarse location; say
  so in your privacy notice if you offer the setting.
- The people directory (`people_directory`) keeps, for each team a person acts in, the name and, only while the
  identity provider says it is verified, the primary address their own session carries, and when they were first and
  last seen there: recorded as they use the app, never from a listing of the identity provider's users. Under the
  provider's organizations it records a person with standing in a bound team; under a fixed org source nobody, unless
  a seam exports `peopleDirectoryRecords` (a `PeopleDirectoryRule` from `@sssb/kit/core/people-directory`; it names
  people by `userId`, and records only on `true`): the server-only seam, `src/app-config/server.ts`, which may import
  `config/params.ts` and so name admins the deployment configures at their first sighting, or the abilities seam,
  which the browser bundles too, so its rule imports the type with `import type` and reads only your own data
  (`ctx.db`). With both, either one's `true` records. A person no rule admitted is asked again five minutes later.
  The same admission decides whose sign-ins the audit trail records (`sign-in.succeeded`, the teams-and-audit topic).
  A row stays while
  its team exists, until the person is erased: say so in your privacy notice. Their erasure
  deletes their rows, their copy lists them (`peopleDirectory`), and an account an erasure kept (`AUTH_ACCOUNT_ERASURE=keep`) may be recorded again when a later session of theirs acts in a team the rules admit them to. `params.auth.peopleDirectory: 'off'` records
  nothing more and names nobody from it, and keeps what was recorded for the erasure and the copy. Never read or write
  the table in your own code: names come through `loadPeopleNames` and `loadAuditActors` (UI).
- `expectPersonErased` (`@sssb/kit/testing`) asserts in the app's own tests that no text or json column of the tenant
  still holds a person's id or an address.
  The check's dynamic part erases each seed person and proves only what the seed holds: give the seed rows in a listed
  table, or prove its entry with `expectPersonErased` in a test of your own.
