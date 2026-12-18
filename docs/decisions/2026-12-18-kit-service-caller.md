# The kit ships `withServiceCaller`, and the scan knows it by its file

2026-12-18 · `feat/kit-service-caller` · safeinsights/sssb#942

The authorization scan required a `service/` route to be a call to an imported `withServiceCaller`, and trusted the
`actor` it hands its function as a verified machine, but knew the wrapper by its name alone. The kit shipped none, so
every app wrote its own, and one that verified nothing passed: a probe replaced the showcase's with a wrapper handing
every caller a machine actor of an org named in a header, and every `service/` route still read `authorized`.

- **`withServiceCaller(handler, options?)` is the kit's** (`@sssb/kit/server-lib/service-caller`). It verifies with
  `verifyServiceCaller` over SSSB's database and answers every failure with the same opaque 401; hands the handler the
  verified `identity`, the machine `actor` `abilityActorFromService` builds from it, the request and the params; and
  answers a refused state-machine hop as 409 `{ error: 'invalid-transition', from, to }` (as the showcase's wrapper
  did, through its own `mapPortErrors`), then the port errors as `mapPortError` does. `options` go to
  `verifyServiceCaller` as they are (`allowNoAudience`, `maxTokenAge`).
    - A port error while the key is read (the database unavailable) is answered by `mapPortError` too, a 503 with
      `Retry-After`, where the showcase's wrapper let it through as a 500.
    - No cross-site guard: a machine sends no cookie, as before.
- **The scan pins it to that file** (`SERVICE_CALLER`, `isKitServiceCaller` in `packages/kit/src/authz/route-scan.ts`),
  as it pins `requirePersonCaller`: under any local name or through a namespace import of the module, by the file the
  import resolves to through the app's installed kit (`sameModule`). In both places it trusted the name: the gate the
  `service/` rule requires (`wrappedBy`) and the actor it takes from the wrapper's parameter (`Reach.wrapped`). A
  wrapper of the app's own under the name, imported directly, through a re-export or through a namespace, now matches
  no gate, and its parameter is any wrapper's, refused as the caller. The probe is a test in `route-scan.test.ts`, seen
  failing before the change; `authorized-mutations.test.ts` has the policy-level case.
- **The scan trusts the `actor` only in a function nothing else can call** (`onlyServiceHanded` in `route-scan.ts`).
  A function written in place is trusted. A named one is trusted only when every reference to it in the file is the
  first argument of a call to SSSB's `withServiceCaller`; it is refused when it is exported, when a named function
  expression calls itself, or when the file calls `eval` directly. The reviews found the narrower rules first tried
  (a second argument of another wrapper, then that pre-pass's own gaps: an alias, an object, `.bind`, a forwarding
  function, an export) one shape at a time, so the rule is stated over every reference instead.
- **`verifyServiceCaller` refuses an `iss` holding a control character** (C0 or DEL), as any bad token is: a 401. A
  NUL reached the key query, which Postgres refuses, and answered a 500. A length cap was tried and dropped: slugs have
  no length limit elsewhere, and a long `iss` matches no key and is already a 401.
- **The fixture's service route imports the kit's wrapper**, and its stand-in is gone. The fixture's routes are
  scanned, never served, so the real module costs nothing there; a stand-in could not be the gate any more.
- **The showcase uses it**: its `src/app/api/service/respond.ts`, the wrapper's test (moved to the kit, in the fixture's
  vocabulary) and the test's key helper are deleted.
- **Rejected: an exemption for an app's own wrapper** (the issue's open question), say with a `mustMatch` requiring a
  call to `verifyServiceCaller`. The scan cannot see that such a wrapper hands its function the actor it verified rather
  than one from the request, which is the whole claim; an app whose needs the kit's wrapper does not meet should say
  which, in an issue, so the kit's grows the option.
- **Changeset: a `minor`, Action `required`.** An app whose `service/` routes use a wrapper of its own fails the
  conformance suite's `authz-mutations` check until it imports the kit's.
