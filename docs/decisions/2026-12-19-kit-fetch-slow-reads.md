# `kitFetch` rides out a slow or failing read, not only a 503

2026-12-19 · `feat/kit-fetch-slow-reads` · safeinsights/sssb#989

`kitFetch` asked a read again only after a 503 `database-unavailable`, and showed `WakingNotice` only then. On a paused
Aurora database a first read can hang for about 15 seconds inside the server's own resume budget and then succeed, with
no 503 at all. An adopter's client also covered gateway errors, timeouts and dropped connections, so it kept its own.

- **What a read retries.** A 503 `database-unavailable` (as before), a 502, 504 or 408 whatever its body, a failed
  connection (`fetch` rejects), and an attempt cut by the per-attempt timeout. Each waits the answer's `Retry-After`,
  else the same 1, 2, 4, 8 second back-off. A 503 of another kind (a model provider's) is still answered as it is: it
  is the route's own refusal, which a retry would only repeat.
- **What a read is.** A GET or HEAD, or a write the caller marks `repeatable: true`, as before. A write not marked
  repeatable is sent once, never cut by the kit, and shows no notice, since a write that timed out or lost its
  connection may have happened (the issue's open question). The caller's own `signal` still ends any call at once,
  with no retry.
- **The per-attempt timeout is 32 seconds**, not the 20 of the adopter's client and the issue, and is the
  `attemptTimeoutMs` option of `kitFetch` and `useKitFetch`. The Opus review showed what 20 would cost. A read or a
  repeatable write that legitimately takes 20 to 30 seconds (an LLM call, whose deadline is 25 seconds inside a
  30-second server function) would be aborted and paid for again, up to three times, and would end in a
  `TimeoutError` where it had succeeded. Past the function's 30 seconds the cut only ends an attempt the server can no
  longer answer. No attempt runs past the 70-second cap: the last one gets what is left. With under half a second left
  (a sleep that woke late, a tab the browser throttled) the last outcome is answered rather than a cut that is all but
  certain. A cut attempt aborts with a `TimeoutError`, which is thrown if it was the last.
- **What no retry can mend fails at once.** A write whose body is a `ReadableStream` is sent once whatever
  `repeatable` says, since a stream cannot be sent again. Headers are checked before the first attempt, so an invalid
  one throws at once instead of being ridden out for 70 seconds. A failure that `fetch` reports like any network
  error (a blocked URL) is still retried until the cap. The caller's own `signal` keeps ending the body's download
  after the headers arrive, and a retried answer's body is cancelled before the wait.
- **The notice** starts timing when a read starts and shows at 3 seconds, answered or not, so a read that simply hangs
  shows it. Its wording ("the database may be waking") is kept: a slow first read after a pause is the common case,
  and the notice says "may".
- **Tests** (`kit-fetch.test.tsx`):
    - each status, HEAD included;
    - a dropped connection retried and then thrown at the cap;
    - a cut attempt and its `TimeoutError`, the 32-second default, and the cap on the last attempt;
    - a late wake answering the last outcome;
    - the caller's abort (already aborted, and during an attempt with a wait that ignores it);
    - a stream body sent once, and a bad header thrown up front;
    - a non-repeatable write sent as it is;
    - the notice for a slow read with no 503, and none for a write.

    Each of these mutants turns tests red: emptying the retried statuses, dropping the per-attempt cut, never scheduling
    the notice for a read, dropping either check of the caller's abort, or dropping the late-wake guard.
