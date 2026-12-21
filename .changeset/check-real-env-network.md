---
'@sssb/tools': patch
'@sssb/kit': patch
---

### `sssb check-real-env --network` asks the Clerk instance whether a required second factor can be set up

**Kind.** operator

**Action.** optional

**What changed.** A deployment that requires a second factor of a Clerk instance with no authenticator-app strategy
locks out whoever it covers and holds no second factor yet. With `--network`, `check-real-env` reads the instance's `/v1/environment` after the
environment's checks pass, fails that case (and a required second factor it cannot check), and reports
`reverification: false`. Without the flag nothing changes and no network is reached. The `auth-second-factor` cutover
row names the command.

**To adopt.** Before go-live, from each app and with that deployment's real-mode environment, run
`pnpm exec sssb check-real-env --network`.
