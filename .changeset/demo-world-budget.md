---
'@sssb/kit': patch
---

### A hosted demo's world has a size bound

**Kind.** operator

**Action.** optional

**What changed.** A hosted demo (`DEMO_MODE=1`) is driven by anyone who reaches it, so a visitor signed in as anyone
could grow its world (uploads, mail, invitations, database rows) until the server's disk was full
(safeinsights/sssb#829). Its world's live directories, the database's included, may now take at most
`DEMO_WORLD_MAX_BYTES` of disk (a whole number of bytes, 512 MiB by default) and hold at most 50,000 files. Past
either, a storage upload or copy, an email or
SMS send, an invitation, and every database `INSERT`, `UPDATE` or `MERGE` are refused with a new `DemoWorldFullError`
(`@sssb/kit/ports/errors`), which `mapPortError` (`@sssb/kit/server-lib/route-respond`) answers with 507
`{ "error": "demo-world-full" }`; reads and deletes still run, the database's migrations and seed are never refused,
and a Simulator reset empties the world. A page view's
analytics event and a webhook delivery's record in the Hooks tab are dropped instead. A hosted demo also keeps no
caught LLM request and serves no LLM tab, so no visitor reads another's prompts. Nothing changes anywhere but a
hosted demo.

**To adopt.** Where you host a demo build, set `DEMO_WORLD_MAX_BYTES` below the host's free disk if 512 MiB does not
fit it, and keep it above a freshly reset world's size. A route of your own that catches errors without SSSB's
`mapPortError` answers `DemoWorldFullError` itself (507 is the status SSSB uses).
