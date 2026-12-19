---
'@sssb/cdk': minor
'@sssb/kit': minor
---

### A longer server timeout is one parameter, and the tick's windows follow it

**Kind.** operator

**Action.** required

**What changed.** `params.server.timeoutSeconds` in `config/params.ts` (a whole number of seconds from 30 to 180, 30
when left out) is the server function's timeout: `SssbApp` sets it on the function, passes it to the server as
`SERVER_TIMEOUT_SECONDS`, and gives the scheduled tick's function two of those invocations and the wait between them.
The kit derives the tick's windows and deadlines from it: under a longer limit every window but the sweep's moves later
by as much as the limit exceeds 30 seconds, so a job a schedule or a retry runs inline under the in-process runner
leaves the job retries, the webhook deliveries and the personal-data work their time, and each window keeps its
distance from the end of the server's time (a delivery's window closes 14 seconds before it, an export's copy stops 3
before it). At 30 seconds every window is what it was. How long a claimed inbound-mail run is taken to be still running
is two minutes, or the limit plus 90 seconds when that is longer; a personal-data run's and a webhook delivery's claims,
and the wait for a hold's announcement, are longer by as much as the limit exceeds 30 seconds. The LLM port's default deadline stays 25 seconds:
requests through the distribution still get CloudFront's 30 seconds to answer, whatever the function's limit. A value
out of bounds fails the synth, and on the server a malformed `SERVER_TIMEOUT_SECONDS` fails what reads it (the tick,
inbound mail's intake, a personal-data run), naming the variable.

**To adopt.** `server` is now a group of `params` that `SssbApp` reads, and it refuses any key in it but
`timeoutSeconds` at synth (`SssbApp: params.server has no <key> (it takes timeoutSeconds)`): an app that kept settings
of its own under `params.server` moves them to a group of another name before it upgrades. An app whose in-process jobs
need more than 30 seconds inside the tick sets the limit in `config/params.ts`:

```ts
server: {
    timeoutSeconds: 120 as number,
},
```

Anything longer than 180 seconds belongs on the CodeBuild jobs runner (`ports.jobs: 'codebuild'`).

**Now deletable.** An escape hatch that raises the server function's or the tick function's timeout by its construct
id, and a `runScheduledTick` budget whose windows were derived by hand from that timeout (the deliveries' and the
retries' windows at the timeout less 14 seconds).
