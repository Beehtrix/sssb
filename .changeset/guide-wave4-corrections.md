---
'@sssb/kit': patch
---

### The guide's notification-email rule is back, and its simulated-mode details say what the code does

**Kind.** none

**Action.** none

**What changed.** The guide's `notifications` topic again carries the rule for a custom notification email
(`notificationEmailHtml`: the copy it is handed is already escaped, the function stays pure, and its link is the
`actionUrl` it is given), which an earlier edit in this release had dropped while the feature still ships. The
`tests-and-dev-loop` topic now lists what the Simulator's world clock leaves on real time (download links, upload
targets, the session cookie and its second-factor stamps among them), and its and the `teams-and-audit` topic's note on
the agreements recorded when an invitation is accepted now covers an existing account of another tenant. Run
`pnpm exec sssb guide` after upgrading to refresh your copy.
