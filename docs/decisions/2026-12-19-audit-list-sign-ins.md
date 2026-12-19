# The audit list: its subject from the server seam, credential badges, system writers, paging in the address

2026-12-19 · `feat/audit-list-sign-ins` · safeinsights/sssb#557, safeinsights/sssb#959, safeinsights/sssb#108

The maintainer accepted that the kit's audit list closes the gaps an app met when it tried to carry its activity page on
it (safeinsights/sssb#557): a list subject an app with config-defined admins can express, a mark for the credential that
acted, a system actor in the Who filter, and paging that survives a reload. These are the details decided while building
it.

## The list's subject

- **The server-only seam may name it.** `src/app-config/server.ts` may export `auditListSubject(user)`, answering now or
  with a promise, so an app under a fixed org source can name its readers from its deployment parameters or its own
  data. The audit seam's export keeps working; an app that exports it from both is refused, so no reader is judged by
  one seam here and the other there.
- **So the helpers are async.** `auditListSubjectFor` and `canReadAuditList` return promises: the server seam is loaded
  with `import()`, which a synchronous function cannot wait for. Callers `await` them (a breaking change, filed `minor`).
- **A server seam that fails to load refuses the list.** The read fails closed rather than falling back to the audit
  seam or to `AuditEvent`, which would judge the reader by a subject the app did not choose: `auditListSubjectFor` and
  `authorizeAuditList` throw. `canReadAuditList`, which only decides whether a link is offered, answers false instead,
  with a warning in the log, so the page that offers the link is not turned into a 500; and so it does for any failure
  of the judgement (an export that throws, rejects, or is refused), which the review found still threw there.
- **One judgement, in an unpublished module.** `server-lib/audit-list-subject.ts` judges both seams' answers by the same
  rules (never one of SSSB's subjects but `AuditEvent`, a plain object, a copy with the judged type), so the
  conformance suite applies exactly those rules to a seam it substitutes.
- **The conformance option stands in only for a seam that cannot load.** Under Vitest a server seam that imports the
  app's registry cannot load (`server-only`); the `audit-seam` check then judges the suite's `auditListSubject` option
  when given. Without it, a seam whose source may export `auditListSubject` (read with TypeScript: a declaration, an
  `export { … }` naming it, an `export * from`, a destructured export, and any CommonJS export, `export =`,
  `module.exports` or the name `exports`, which may carry any name) fails the check, since its subject would go
  unjudged; one whose source names none leaves the audit seam's export to be judged alone. A seam that loads is judged
  as it is.

## The credential badge

- **`credentialKind` on the list's rows and the hooks' rows, optional in the types.** SSSB always sets it (null where
  a row recorded none); optional keeps hand-built items, stories and test seeds compiling.
- **A badge for any kind but `session`.** SSSB's kinds have their own words ("by API token", "by service key", "by
  email"); any other reads "by another credential". The raw kind never reaches the page, not even as an attribute,
  since an app's kind names are its own.

## System writers

- **An unlabelled `system:` writer reads "System".** The fallback was "The app"; it is now "System", and a test reads
  every `system:` literal in the kit's source against both catalogs.
- **The Who filter offers SSSB's writers that acted in the team**, labelled as their rows read, after the people, within
  the same 200-candidate limit. An unlabelled or malformed `system:` id is never offered. The filter's label is "Who".

## Paging

- **Previous and Next replace "Show more".** A cursor in the address cannot rebuild an appended list on a reload, so
  the screen shows one page at a time (`hasPrevious`, `hasNext`, `onPrevious`, `onNext`).
- **Previous from a bounded stack in the address.** The address carries the page's cursor and up to 20 earlier ones
  (`back`, joined with `.`, which base64url never holds), so Previous works after a reload or from a shared link, which
  history alone could not offer. Past 20 the oldest drops, and Previous from the oldest kept page returns to the first.
- **History.** Next and Previous push an entry, so Back and Forward step through pages; a new filter replaces the entry
  and starts at the first page.
- **The position is its own type** (`AuditListPosition`), apart from the filters, since `loadAuditPage`'s query stays
  filters only; the page checks the cursors' shape again on the server, sending an unreadable one to the plain path.
- **The pager's buttons stay mounted**, marked unavailable at either end, so focus is not lost; the pager is hidden
  while the filters have a single page.

## Sign-in rows

- **`sign-in.succeeded` is the person's, with the subject `User` and their id.** Both the actor and the subject are the
  person, so their erasure replaces both with the pseudonym and their copy of their data carries the row as any other of
  theirs; the detail names nobody (a 16-hex-digit prefix of the SHA-256 of the provider's session id, and when the
  session began).
- **Recorded where the people directory is told of a session.** The configured auth port hands both the same session,
  at once, from `getCurrentUser` and `requireUser` only, after the second-factor check: a pending session, a refused one
  and a credential never reach either. Under the provider's organizations a person with standing in a bound team is
  recorded; under a fixed org source only a person the app's `peopleDirectoryRecords` admits, and nobody without one,
  by the directory's own admission code (`admittedTeam`). A security review found the first cut, which recorded
  everyone the port placed in the home org, role `none` included, wrote a row naming the user id of every person of
  another product sharing the identity instance into the home org's trail: a fixed org source places them all there.
  The rule that already decides who the app names is the one that decides whose sign-ins are its to record.
- **Once, by an index, not by a lock.** Migration 0041's partial unique index on `(tenant_id, org_id,
(detail->>'session'))` for the verb, and an insert with `ON CONFLICT DO NOTHING`, which needs only the INSERT
  `app_user` holds. The conflict has no target: Kysely's builder cannot name an expression column, and the only other
  unique key a new row can meet is its fresh random id. The insert is one statement that also declines while an erasure
  of the person runs or settles, and past a two-minute deadline by the database's clock (or one more than three minutes
  ahead of it), as the people directory's sightings do. It answers `written`, `exists`, `erasing` or `late`.
- **A process remembers what it settled** (`written`, `exists`, `erasing`), at most 10,000 keys, then forgets them all,
  so a session costs one write per team per process. A write holds the request at most a second; one that fails, runs
  over or comes back `late` is not remembered, so the session's next request tries again, and one the database could not
  take (a connection or resource SQLSTATE, a network errno, or the Data API transport's `DatabaseUnavailableError`)
  holds the process off for 30 seconds. One key's write that only runs past its second holds off nothing else: the
  review found that reading it as an unavailable database paused every sign-in in the process for 30 seconds over one
  slow write. A write still on its way when its second runs out is let go, so a hung connection is not joined by every
  later request. Under the provider's organizations a session with no standing in a bound team is not remembered either
  (the next request may have gained it; deciding costs no database call); under a fixed org source, a session the rule
  declined (or threw for), or whose home org cannot be found, is left alone for five minutes, then asked about again, as
  the directory asks again.
- **Clock skew pauses the writes.** A write that comes back `late` within its one-second budget was not held up, so the
  database's clock differs from the server's by more than the window, and every later write would meet the same: the
  process logs it once and tries nothing for 30 seconds, then tries again.
- **The session's id.** `AuthUser.session` (`{ id, startedAt? }`). Clerk's adapter fills the id from the session
  token's `sid` and leaves the start out: the token does not carry it, and reading the session from Clerk on every
  request to learn it costs a call the row does not need. The simulated sign-in writes a random `sid` and its start into
  its cookie; an org switch and a step-up carry them over, a new sign-in starts a new one. A cookie written before has
  none, and records nothing until the next sign-in.
- **`sign-in.failed` is recorded by SSSB's verifier, not by `requirePersonCaller`.** `verify` answers null for a dead
  token, so the caller never learns which row it matched; the verifier, which looked it up, records it (a second lookup,
  on the refusal path only, finds the dead row by the same hash), and `standingLost` records a token whose owner left the
  team. `PersonCredentialVerifier` is unchanged, so an app's verifier works as before and records nothing: the verb's
  label speaks of a personal API token, which an app's credential is not.
- **The rate limit is a process map and a check in the insert's own statement**: at most one row per token per 15
  minutes, by the token's row id within its tenant, on the window's own partial index (0041). The same statement
  declines while an erasure of the owner runs or settles and past a two-minute deadline its caller sets when it reads
  the request, as the session's insert does: the review found the first cut, a check and an insert with neither guard,
  could land a row naming an erased owner after the erasure's settle pass. Two servers refusing the same token at the
  same instant may both write; a script retrying a dead token writes a row or two, never one per request. A token that
  matches no row names no tenant: a log line at most once a minute, with a count.
- **The same 401.** The refusal's answer does not depend on whether a row was written, and the recording holds it at
  most a second, the lookup included.
- **Its timing may say a token was once real.** A refused token that matches a revoked or expired row is answered once
  its row is written (up to the one-second budget, the lookup included; a refusal of a token this process already recorded
  inside its window does not wait), while one that matches no row is answered as
  soon as the lookup finds nothing (and a malformed one at once), so a holder of a leaked token's text can tell from
  the delay that it was once a real token. Accepted: the caller already holds the secret, and a write left to run
  after the response would be lost where a serverless process is frozen once it has answered.
- **Hidden unless asked, in every group.** The `sign-ins` group holds both verbs, but failed sign-ins are listed only
  with `failed=1` (`AuditListQuery.failed`, the screen's checkbox), whatever group or search: one rule for the URL, the
  filter and the search, and a dead token a script keeps sending cannot crowd the list. Choosing the group shows the
  successful sign-ins; the checkbox beside it adds the failed ones.
- **The static demo** writes its twin of `sign-in.succeeded` when a person signs in and on each team they first act in,
  with a random stand-in for the hash.
- **Two costs accepted in the security review.** A well-formed token naming a real tenant that matches no live row
  now costs a second read (the dead-row lookup) before its 401, inside the same 1 s budget: one read by hash with a
  liveness flag would save it, at the price of a store function shaped for this one caller. And `AuthUser.session`
  rides wherever a route serialises the whole user (the person's own session id, which authorises nothing alone); a
  route that returns a user to the browser should pick the fields it shows.
