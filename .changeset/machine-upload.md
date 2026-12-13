---
'@sssb/kit': patch
---

### A machine caller can upload a payload past the 1 MB request cap

**Kind.** seam

**Action.** optional

**What changed.** A request body stops at 1 MB behind `SssbApp`, for a machine caller too. The new
`@sssb/kit/server-lib/machine-upload` has the two halves of a direct upload to your store: `mintMachineUpload` gives the
caller a target, and `confirmMachineUpload` checks what was stored (its size and its type) and returns the key of an
object that will not change. `deleteMachineUpload` removes one upload, confirmed or not. Keys are built from the verified caller's tenant and org, so one team cannot reach
another's upload.

**To adopt.** Nothing, unless a machine caller has more than 1 MB to send. Then write two `service/` routes that
authorize and call them, with the kind, the content type and the ceiling as your constants. The section "Machines that
call your app: service keys" in SSSB's `docs/adopting-reference.md` has the shape, and what the caller does with the
target. Mint with the id of a row of your own, or record the id when you mint: nothing expires a confirmed upload, and
you delete it by that id. Prove it on your own bucket with the cutover row `machine-upload`.

**Now deletable.** A mint-and-confirm pair of your own for machine uploads, and an API Gateway added to get a larger
body in.
