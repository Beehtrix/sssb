---
'@sssb/kit': patch
---

### One named service key may verify a token with no audience

**Kind.** seam

**Action.** optional

**What changed.** A service token must name your app in `aud`. For a counterparty whose system sends none and cannot be
changed, an operator can now name its key, with a reason, in `service_keys.no_audience_reason`. A token of that key's
with no `aud` then verifies, if it is at most 5 minutes old, and the identity `verifyServiceCaller` returns has
`noAudience: true`. Every other key still refuses such a token, and a token that names another audience is refused on
every key. No key has a reason until you give it one.

**To adopt.** Nothing, unless you have such a caller. Then set the column on its one key, as the table's owner, and read
"Machines that call your app: service keys" in SSSB's `docs/adopting-reference.md` for what you accept by doing so.

**Now deletable.** A verifier of your own for tokens signed as SSSB's are but for the audience.
