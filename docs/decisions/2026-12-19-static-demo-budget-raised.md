# The showcase's static demo budget is raised to 1,260,000 bytes for the wave-4 parity work

2026-12-19 · `feat/demo-fill-app-secrets` · safeinsights/sssb#1079

**Decided by the maintainer, 2026-12-19.** In the maintainer's words: "Raise it, with record".

**The numbers.**

- The showcase's static demo budget goes from 1,233,000 to 1,260,000 bytes. It is the argument of `check:demo-size` in
  `apps/showcase/package.json`, and its history is in `apps/showcase/DEMO-SIZE.md`.
- The demo measured 1,222,601 bytes on the wave's base before this work (19f46fba).
- It measured 1,229,644 once slice 6 had merged (`int-p2-wave4` at 9fef17c4), and 1,233,961 with this branch on top.
  That is 961 bytes over the old budget, which is what turned CI's `demo-static (showcase)` red.
- The new budget is 2.11% over 1,233,961, which leaves 26,039 bytes of room. It still sits below the demo built without
  the Mantine pruning, about 1,373,070 bytes.
- The starter's budget is unchanged: its demo is at 1,031,394 of 1,070,000.

**Why.** The growth is the parity the development approach asks of the static demo: "Every feature ships its in-memory
twin". Nearly all of it comes from the wave-4 slices that close the gaps between simulated mode and real mode:

- **Slice 6, about 6.9 KB** (`fix/demo-twins-share-rules`, safeinsights/sssb#1080). The static demo's twins now import
  the server's own rules rather than copies that drifted.
- **Slice 4b, about 4.3 KB** (this branch). The demo fill's control, an app's own kinds of secret, and its copy in both
  locales.
- **The SMS channel, 118 bytes** (#1078).

Nothing incidental grew: there is no new dependency and no asset. The fill's control and copy are already one module
and one block of the `shell` namespace.

**About 2%, not `DEMO-SIZE.md`'s 3%.** The maintainer chose the smaller margin, so the next growth is looked at sooner.
The file's rule is unchanged; this raise is the exception it records.

**When the next raise comes back to the maintainer.** Any further raise of the showcase's budget goes to the maintainer
before it is made, with what grew and what was tried first. The time to ask is when `check:demo-size` warns of less
than 2% headroom, which at 1,260,000 means past about 1,234,800 bytes, so the next slice that grows the demo by more
than about 800 bytes will meet it. That is the same pace the one-raise-per-branch rule in `apps/showcase/DEMO-SIZE.md`
sets: no branch raises the budget a second time without asking.
