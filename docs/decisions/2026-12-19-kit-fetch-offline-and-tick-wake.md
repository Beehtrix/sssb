# `kitFetch` stops riding out what no wait mends, and the tick stops waiting on a silent database

2026-12-19 · `fix/kitfetch-tick` · safeinsights/sssb#1014, #1016

The whole-branch review of int-p2-wave2 found three ways `kitFetch` (`packages/kit/src/components/kit-fetch.tsx`) spent
time or memory on reads it could not mend. It also found that the scheduled tick's wake (`wakeDatabase`,
`packages/kit/src/server-lib/scheduled-tick.ts`) grew with the server's time limit.

- **A network failure is asked again twice in a row at most, and not at all offline.** Since #989 a failed connection
  was ridden out like a waking database, so a read made offline threw only after about 63 seconds, with the waking
  notice up. A database that is resuming answers through the server (a 503, or a slow answer). It does not drop the
  browser's connection, so a failure with no answer at all is a lost network, a name that does not resolve or a server
  that is down. Two more tries mend a blip. A third failure in a row is thrown, after the back-off's two waits (1 and 2 seconds when nothing was retried before them; the
  back-off counts every retry of the call, so after earlier 503s they are longer).
  While `navigator.onLine` is false none is retried: the first failure is thrown. Any answer in between, even one asked
  again, starts the count again. A cut attempt is not a network failure and does not count.
- **A cut attempt's successor may run twice as long.** The 32-second cut sat past the 30 seconds a server function
  could run. Since #951 a deployment may raise that limit to 180 seconds, and then a read the server would answer in,
  say, 40 seconds was cut at 32 and sent again, every 32 seconds until the 70-second cap: the server did the work two
  or three times and the read still failed. Each attempt after a cut now gets twice the last attempt's cut (32, 64,
  then 128 seconds), within what is left of the cap. Such a read is cut once, and its second attempt has the cap's
  remainder, about 37 seconds. Behind CloudFront, whose 30-second wait answers a 504 before the cut, nothing changes.
  Raising the 70-second cap with the server's limit was left alone. The client does not know the limit, and the cap is
  what bounds how long a person looks at a waiting page.
- **The abort forwarding no longer leaks.** Each attempt added a listener to the caller's `signal` to forward an abort.
  It was removed only when the attempt failed, so an attempt that was answered and then asked again (a 503, a 502)
  left its listener behind, and a page-long signal collected one per retried attempt. Where the browser has
  `AbortSignal.any` (Chrome 116, Firefox 124, Safari 17.4), the attempt's `fetch` gets one signal from both, and
  nothing is added to the caller's. Next's default browser floor is below that (Chrome, Edge and Firefox 111, Safari 16.4: `MODERN_BROWSERSLIST_TARGET` in
  Next 16.4.6's `dist/shared/lib/modern-browserslist-target.js`), so elsewhere the listener stays, and
  it is removed for every attempt the call does not answer. The answered response's listener stays, because the
  caller's abort must still end its body's download. That leaves one listener per call, not one per attempt.
  `AbortSignal.any` is called on `AbortSignal` itself: happy-dom's needs it as `this`.
- **The tick's wake gives up after 30 seconds by default** (`WAKE_GIVE_UP_CEILING_MS`). It gave up at the tick's last
  start, the deliveries' window plus two seconds: 18 seconds under a 30-second limit, but 168 under a 180-second one,
  the whole invocation spent on a database that never answers. A resuming cluster answers in 12 to 14 seconds
  (measured, #361). Thirty seconds leaves room for a slow resume, and below a 42-second limit the last start comes
  first, so the default is unchanged. Past it the tick answers its 503, with nothing run, and the scheduler tries
  again. A deliveries window of `Infinity` still unbounds the wake, as it unbounds the drain. The round-1 review found
  that this overrode a deployment that raised the RDS Data API transport's resume wait on purpose
  (`DATABASE_RESUME_BUDGET_MS`, up to 15 minutes): on that transport the ceiling is now the larger of 30 seconds and the
  budget plus 5 seconds (`wakeGiveUpMs`), still never past the tick's last start. On `pg` there is no such setting, and
  the pool sets no connect timeout, so the ceiling is the wake's only bound there.
