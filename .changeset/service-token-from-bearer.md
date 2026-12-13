---
'@sssb/cdk': patch
'@sssb/kit': patch
---

### A machine caller can send its token as `Authorization: Bearer` through the distribution

**Kind.** operator

**Action.** optional

**What changed.** CloudFront replaces `Authorization` with its own signature on the way to your server, so a service
token sent there never arrives, and callers send `x-sssb-service-token` instead. For a caller whose system you cannot
change, `SssbApp` takes `serviceTokenFromBearer: true`: the distribution's viewer-request function then copies
`Authorization: Bearer <token>` into that header first. It is off by default, and your deployed function does not change
until you turn it on. The kit also reads `Bearer` in any letter case now.

**To adopt.** Nothing, unless you have such a caller. Then set the option and deploy, and prove it with the cutover row
`service-token-from-bearer`. SSSB's recipe `docs/recipes/legacy-machine-api.md` also keeps that caller's old address.

**Now deletable.** An API Gateway, or a second distribution, that exists only to get a Bearer token to your server.
