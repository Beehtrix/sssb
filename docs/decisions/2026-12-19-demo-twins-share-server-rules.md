# The static demo's twins read the server's rules from core

2026-12-19 · `fix/demo-twins-share-rules` · the fake/real divergence review, slice 6

The static demo's twins (`packages/kit/src/demo-static/`) re-implemented five of the server's rules by hand, and each
had drifted:

- the copy of a person's data exported a notice's `payload` and an audit row's `subject_id`, which name other people;
- any webhook endpoint URL was registered;
- `job.status_changed` fired only at a job's end;
- inbound mail matched a person by the raw `From` header, with no sender verdict;
- four of the server's audit verbs were never written.

Each rule now lives once, in a pure module under `@sssb/kit/core/` that the server and the twin both read, and a test
binds each side to it.

## The rules and where they live

- **The copy's sections and columns:** `core/personal-data-copy.ts`.
    - `FRAMEWORK_EXPORT_SECTIONS` moved there; `db/personal-data-export.ts` re-exports it.
    - New: `FRAMEWORK_EXPORT_COLUMNS`, and `exportRow`, which both builders make every row with.
    - `exportRow`'s type asks for every column. At run time it keeps only the listed ones, so nothing outside the list
      reaches a copy whatever a caller passes.
    - The demo fills what its world does not keep with null: a preference's `updated_at`, an acceptance's `metadata`, an
      audit row's `credential_kind`, an inbound mail's bodies.
- **The webhook URL:** `core/webhook-url.ts`.
    - It holds the http(s), user-and-password and bad-port rule, and the address tables. The tables moved from
      `server-lib/webhook-target.ts` and `webhook-dispatch.ts`, which import them back.
    - `literalHostRefused` judges a literal host without `node:net`. A WHATWG URL writes every IPv4 literal in dotted form
      and every IPv6 literal in brackets, so those two shapes are every literal there is.
    - DNS stays server-only. The demo has no resolver and accepts a name, as a simulated server does.
    - `checkWebhookTarget` now refuses a private literal from the URL alone, before any lookup: the same answer as before,
      with one lookup fewer.
- **The hops that fire `job.status_changed`:** `JOB_STATUS_CHANGED_STATUSES`, in a new seam-free `core/job-status.ts`.
    - It holds `JOB_STATUSES` and `jobStatusMachine` too; `core/jobs.ts` re-exports them.
    - The demo cannot value-import `core/jobs.ts`: it imports the app's jobs seam and, through it, every handler. That is
      why `demo-static/job-retry.ts` is a hand copy.
    - The list is derived from the machine: every status a transition reaches.
    - The demo now emits at the hop into `running` too: a job's attempt, an actor's claim, a builder walking a queued job
      through, and a scheduled digest.
- **The inbound sender:** `inboundSender` in `core/inbound-email.ts`. It gives `claimedFrom`, `senderAuthenticated`, and
  `fromEmail`, which is null unless the sender is authenticated.
    - The server's intake calls it.
    - The demo's handler contract (`DemoInboundContext`) gains `claimedFrom` and `senderAuthenticated`, and its `fromEmail`
      becomes `string | null`, as the server's `InboundContext` is.
    - The Simulator's compose (shared by both hosts) gains a switch, on by default, that sends mail whose sender is not
      authenticated: the server's compose route then passes no verdict, and the demo does the same.
- **Audited events:** `FRAMEWORK_AUDIT_ACTIONS`, the server's list, already existed.
    - The demo now writes `job.submitted`, `schedule.fired`, `webhook.delivered` and `webhook.dead`, with the server's
      subjects and details.
    - The writer ids moved to `core/audit.ts` (`SCHEDULER_AUDIT_ACTOR`, `WEBHOOKS_AUDIT_ACTOR`).
    - The verbs the demo has no event for are named in `demo-static/audit-coverage.test.tsx` with why. A verb both written
      and named there fails the test, so the list says only what is true.

## The erasure twin

`demo-static/erasure-steps.test.ts` holds the demo's erasure to `sssb_erase_person`.

- It migrates a scratch pglite database and reads the function with `pg_get_functiondef`, so it reads the function as the
  framework's migrations leave it, never a copy of its text.
- Each `DELETE` or `UPDATE` of a table is one step, and each step must be named there: what `erasureOf` does for it, or
  why the demo has nothing to do.
- Two steps the twin missed are now mirrored: another account's directory row loses the person's address, and a webhook
  delivery's payload gets the unlinked token.
- Named as not in the demo, because the demo has no such table or column:
    - command-line login codes, device logins and their rate rows;
    - the creator of a schedule or an endpoint, which the demo does not record.

## Size

The showcase's static demo is 1,229,566 bytes against a 1,233,000-byte budget, which leaves 3,434 bytes (0.3%). The base
this branch started from built at 1,222,601, measured before safeinsights/sssb#1077 merged in, so this slice adds about
7 KB. That is the price of carrying the server's rules instead of looser copies. The budget was not raised: it fits.

## Not done here

The erasure twin's one-step run, earlier copies expiring at once, the invite-address check, and the CLI and device
approval pages are outside this slice. So are the static demo's mail and jobs twins under a `none` port
(safeinsights/sssb#1070).
