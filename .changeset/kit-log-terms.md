---
'@sssb/kit': patch
---

### `@sssb/kit/core/log-terms`: the warning lines an operator alarms on, as terms

**Kind.** seam

**Action.** optional

**What changed.** The kit publishes the terms of the warning lines in the server's log that a person must act on:

- `erasureStuck`: an erasure that keeps failing;
- `personalDataOverdue`: personal-data requests due for a day or more;
- `tickDatabaseUnavailable`: the tick met the database unavailable;
- `inboundOutcomeLost`: an inbound email whose outcome was never recorded.

`@sssb/kit/core/log-terms` exports them as `LOG_TERMS`, with `logLineMatches(name, line)` and
`cloudWatchFilterPattern(name)`; `@sssb/kit/core/log-terms.json` holds the same terms for tools that read JSON. Each
line's own test checks the line against its terms, so a rewording fails SSSB's tests and no longer silences your alarm.
The guide's personal-data and callers-and-tokens topics point to them.

**To adopt.** An app that alarms on these lines with infrastructure of its own builds each metric filter's pattern from
the module:

```ts
import { cloudWatchFilterPattern } from '@sssb/kit/core/log-terms'

new logs.MetricFilter(this, 'ErasureStuck', {
    logGroup,
    filterPattern: logs.FilterPattern.literal(cloudWatchFilterPattern('erasureStuck')),
    metricNamespace: 'MyApp',
    metricName: 'erasureStuck',
})
```

An app deploying with `SssbApp` gets these alarms from the construct.

**Now deletable.** Constants of your own holding SSSB's warning lines' wording ("keeps failing", "have been due for a day
or more", "database unavailable") copied for an alarm.
