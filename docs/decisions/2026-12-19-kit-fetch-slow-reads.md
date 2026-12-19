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
- **The per-attempt timeout** is 20 seconds, the adopter's figure, and is the new `attemptTimeoutMs` option, since a
  route that legitimately takes longer (an export, an LLM call) needs a longer cut. No attempt runs past the 70-second
  cap: the last one gets what is left of it. A cut attempt aborts with a `TimeoutError`, which is thrown if it was the
  last.
- **The notice** starts timing when a read starts and shows at 3 seconds, answered or not, so a read that simply hangs
  shows it. Its wording ("the database may be waking") is kept: a slow first read after a pause is the common case,
  and the notice says "may".
- **Tests** (`kit-fetch.test.tsx`): each status, a dropped connection retried and then thrown at the cap, a cut
  attempt and its `TimeoutError`, the cap on the last attempt, the caller's abort, a non-repeatable write sent as it
  is, and the notice for a slow read with no 503 and none for a write. Emptying the retried statuses, dropping the
  per-attempt cut, or never scheduling the notice for a read each turns tests red.
