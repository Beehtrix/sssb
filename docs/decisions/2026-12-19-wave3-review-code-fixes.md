# The code fixes from int-p2-wave3's whole-branch review

2026-12-19 · `fix/wave3-review-code` · int-p2-wave3's review

The review of the integration branch found five code findings (C1 to C5) and six cheap fixes. Each fix came with a test
seen red on the code before it.

- **C1, the SDK's internal exception event skipped every scrubber.** `@sentry/core` sends an event whose hint carries
  `data.__sentry__` (raised when its own pipeline rejects) past the event processors and `beforeSend`, and the
  `beforeSendEvent` hook scrubbed only events with a `type`. The hook now runs `scrubEvent` on every event. An error
  event `beforeSend` already scrubbed is scrubbed twice, which changes nothing: `scrubEvent` is idempotent (a test
  pins it on an event holding every shape it cuts). The real-SDK test (`url-credentials.test.ts`) raises one and
  searches every envelope for the secret.
- **C2, a URL's userinfo was kept.** The scrubber now removes `//user:password@` wherever it cuts a URL: under a URL key
  and in every word of every other string. The pattern runs from a `//` to the last `@` before the next `/` or
  whitespace, so a password holding a raw `@`, `?` or `#` goes whole (the old cut at `?` left part of one). Any scheme,
  and protocol-relative URLs, since the scheme is not matched at all: matching `[a-z][a-z0-9+.-]*://` would rescan a
  long run of letters from each start, quadratic time. The cost is text: a `//` inside a path with an `@` before the
  next `/`, or a URL with no path whose query holds an `@` (`https://h?e=a@b`), loses what is between, never a secret.
  Timed on 1 MB crafted inputs (`//` then letters, `//a@` repeated, `//@` repeated, `://` repeated, `?` and `=?`
  repeated): at most 6 ms. The one new `.replace` is global.
- **The slash-less query whose first parameter has no `=`** (`invite?flag&token=…`) is cut at its first `?` or `#`
  when an `=` follows anywhere in the word. Found with `search` and `lastIndexOf`, not the reviewer's suggested
  pattern (`[?#]\S*=`), which rescans the word from every `?`: quadratic on a word of a million `?`. `why?`, `C#9`,
  `host?secret` and `q=1?x` are kept as before.
- **C3, unauthenticated callers could add `device_login_rates` rows faster than the sweep removed them.**
    - A start now counts its IPv6 /48 first and its network (/64 or IPv4 address) second, so a start the /48 refuses
      writes no /64 row: a holder of a /48 adds at most 120 network rows a minute, plus the /48's own.
    - Misses (polls of codes that name no request) are counted per IPv4 address or per IPv6 /48, never per /64, at the
      same 120 a minute. A live CLI misses only after its request ended, so a site's holders sharing one count costs
      them nothing, and a /64 count beside it would only add rows: with both caps at 120 it could never bind first.
    - The sweep's per-tick bound was one batch (1,000 rows a table) per tenant, about 3.3 rows a second at a five-minute
      tick, under the 2 rows a second one /48 can now add, but not under two. So a tenant whose batch comes back full
      now goes again, at the back of the line after every tenant's first, while the window, the 2-second slice and
      `maxItems` allow; `maxItems` (`maxLoginSweep`) now counts batches, not tenants. An IPv4 botnet still adds a row
      per address a minute, as any per-address limit does; the sweep's rate under the slice is what bounds the table.
    - The proofs: `device-login.test.ts` rotates 200 /64s of one /48 through starts (120 rows, not 200) and through
      misses (`slow_down` after 120, no /64 rows); `login-sweep.test.ts` drains a tenant over three batches in one run,
      after the other tenant's first, and stops on `maxItems` counted in batches. No SQL changed, so no contract run.
- **C4, two revoked reasons had no label.** `restore` and `second-factor` now have one in both catalogs. A test holds a
  map of every reason to the `PersonalTokenRow['revokedReason']` type with `satisfies Record<…>`, so a reason added to
  the type and not to the map fails to typecheck, and the test fails a reason without a label in either catalog.
- **C5, the tour press.** Reproduced: with fake timers, a press whose page goes at 20 s had already been settled as a
  miss at 15 s, which `walkTour` reads at once, where it used to wait out its 60-second step timeout. A page cannot
  tell a slow cross-document move from one that never comes: by the HTML standard's reading, the Navigation API fires
  no `navigateerror` on the old document for a cross-document move that a 204 or a download ends (not measured in a
  browser), and nothing else says a move is still loading. So the verdict waits longer: `PRESS_STAYED_MS`,
  45 s, under the walk's 60 s, so a press whose page never goes is still named as the step's miss before the walk times
  out. The bar's own wait (`OWN_MOVE_UNLOAD_MS`, 15 s), after which it is at rest, and the advance's, are unchanged.
  A page that goes before the verdict resumes after the press from the press's own record, as it did before safeinsights/sssb#1044.
- **`sssb check-server`** asks the bundle at the address its port was proved free on (`::1` or `127.0.0.1`, whichever
  `localhost` resolves to first), where it asked `localhost`. Measured: with an unrelated service on the other family's
  loopback at that port, `localhost` answered with it. A bundle that binds the IPv4 wildcard on a machine whose
  `localhost` is `::1` now meets "nothing answered" at the timeout, not a 500: still a failure, so the test of the wide
  bind accepts either.
- **`sssb package-server`** refuses a `public` or `.next/static` that is not a directory (a file, or a link to one) in
  the walk that runs before `--out` is emptied, where `copyAssets` crashed with `EISDIR` after it.
- **The contract runner**: `embedded-postgres`'s `start` rejects with nothing when the server exits before it is ready,
  so the message now says that instead of `undefined`.
- **`sssb/await-audit-list-check`** passes `use(canReadAuditList(u))` when `use` is React's (named, namespace or
  default import from `react`), and a call stored in a `const` when every read of the `const` is consumed as a promise
  (awaited, returned, chained, a `Promise` combinator's array, `use`'s argument, or another such `const`), with at
  least one read. A `let` is not followed, since it can be reassigned. The probe in `probes.js` is an un-awaited `!`
  form, still reported, so it needed no change; the guide's teams-and-audit topic says what passes.
- **`kitFetch`** throws a `RangeError` for an `attemptTimeoutMs` that is not above zero (`NaN` included), rather than
  falling back to the default: a caller's mistake should be seen where it is made.
- **Changesets.** Each fix has its own, all Kind none, so the wave's existing ones, which the notes branch edits, are
  left alone.
- **The branch's Fable look (fixed on the same branch, each seen red first):**
    - **F1, one /64 could lock its /48 out.** Counting the /48 first, refused or not, let one /64 sending past 120 starts
      a minute use the /48's whole budget (reproduced: its neighbour got 429). Now one transaction
      (`hitDeviceLoginRateWithin`, `db/device-logins.ts`) READS the /48's window first and refuses, writing nothing,
      when it is full; then counts the /64 and refuses past its 30 without touching the /48; then counts the /48 only
      for a start the /64 let through. One /64 uses at most its own 30 of the /48's 120, and a full /48 still writes no
      new /64 row. Hits at the same instant can pass the /48's read by a few, which leaves the bound "about 120". A proof
      on both drivers (`device-logins-proofs.ts`) pins the counts.
    - **F3, the userinfo cut over-cut.** It ran from `//` to the last `@` before the next `/`, so
      `https://app.example?email=ann@gmail.com` became `https://gmail.com`, and `webpack://@acme/…` lost its `@`. It now
      looks only in the authority, `//` to the first `/`, `?` or `#`, takes the last `@` there, and needs a non-empty
      user name. So a password holding a raw `?` or `#` is cut only up to it, as one holding a raw `/` was: those are
      percent-encoded in any valid URL, and nothing can tell where such an authority ends without also taking a query's
      `@` for a host's. `https://example.com,me@x.com` still loses its host: a `,` is a valid userinfo character.
    - **F2, part.** A word whose part before its first `/`, `?` or `#` holds a `:` before its last `@` loses everything
      from the user name's start to that `@`: a scheme-less connection string (`user:pass@proxy:8080`,
      `app:pass@tcp(db:3306)/app`) and `https:u:p@host`. An address has no `:` before its `@`, and `mailto:` is excepted;
      a word like `user:ann@x.test` loses text, never a secret. `https:/u:p@host` (one slash) and a password with
      whitespace are still kept; a URL key's object key is still on the file-for-later list. Timed on 1 MB crafted
      inputs: at most 17 ms for one word, 55 ms for 175,000 short words.
    - **F4**: the lint rule follows each `const` once (a visited set), so `const p = a ? canReadAuditList(u) : p` is
      reported instead of overflowing the stack.
    - **F8**: `kitFetch`'s `RangeError` is thrown only for a call the attempt timeout applies to (a read or a repeatable
      write); a write sent once is sent whatever the option says.
    - F5 (the tour verdict's timing against `walkTour`'s own timeout), F6 and F7 are left for issues.
