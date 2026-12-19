# Demo size budget (the showcase)

The showcase's static demo (`pnpm build:demo-static`) is one HTML file, and `pnpm check:demo-size` fails if it grows
past a byte budget: the argument of `check:demo-size` in this app's `package.json`. The command, `sssb check-demo-size`
(from `@sssb/tools`), holds no number and says what to look at first when the gate goes red; this file is the number's
rule and its history (safeinsights/sssb#659). The starter keeps its own, with a different rule
(`apps/starter/DEMO-SIZE.md`).

## What this number is for

The showcase's budget is SSSB's pace-setter: every framework screen and twin is in this demo, so a framework change
that costs bytes costs them here first. It is about **3% over what the demo measures**, deliberately thin, so that
growth is a decision someone makes on purpose, not a drift. It also sits below the demo built with the Mantine pruning
taken out (`pruneMantineCss()`, in `@sssb/tools`' Vite preset, which `vite.demo.config.ts` uses), so a pruning that
stops turns it red.

## How to change it

- **First look at what grew.** Under 2% of headroom the command warns, and that is the time to look: an incidental
  cause (a module the demo does not need, a whole library pulled in for one function, a base64 asset, a catalog
  namespace) is fixed, not paid for. Raise the number only for a feature.
- **Raise it to about 3% over what the demo measures** at the end of the work, in **a commit of its own**: that commit
  changes the number in `package.json` and adds an entry under "Changes" below, and nothing else.
- **The entry says:** the date and the branch; the number before and after; what the demo measured before the work and
  after it; the largest contributors to the growth; what was tried first; and that the new number still sits below
  the unpruned demo (its size).
- **One raise per branch.** A branch that finds it needs a second one stops and asks the maintainer: two raises in one
  branch (`int-tour-polish`, 2026-12-12, below) are the 3% applied twice, which paces nothing.
- **Newest first.** The decision log (`docs/decision-log.md`) keeps the longer reasoning of each raise; this file keeps
  the numbers.

## Changes

- **2026-12-19, 1233000 → 1260000**, for the wave-4 parity work on `int-p2-wave4` (raised in `feat/demo-fill-app-secrets`,
  safeinsights/sssb#1079): this branch's one raise, decided by the maintainer at about 2% rather than this file's 3%
  (`docs/decisions/2026-12-19-static-demo-budget-raised.md`). The demo measured 1222601 on the wave's base before
  these slices (19f46fba) and 1233961 at the end, +11360, 961 over. The largest contributors: the static demo's twins
  sharing the server's own rules (`fix/demo-twins-share-rules`, #1080), +6925; the demo fill's control, its app kinds
  and its copy in both locales (this branch), +4317; the SMS channel (#1078), +118. Tried first: nothing incidental
  grew (no new dependency, no asset), and the fill's control and copy are already one module and one block of the
  `shell` namespace. 1260000 is 2.11% over 1233961 (26039 bytes of room), and below the unpruned demo, about 1373070
  (1233961 plus the 139109 bytes the Mantine pruning reports removing from the stylesheet).
- **2026-12-18, 1194000 → 1233000**, for personal API tokens (`feat/personal-api-tokens`, safeinsights/sssb#108,
  on `int-p2-wave2`): this branch's one raise. The demo measured 1193188 on the base (CI's `demo-static (showcase)`
  for #993, 812 bytes under) and 1197092 at the end, +3904. Nearly all of it is the framework catalog, which the demo
  inlines whole in both locales though it renders no token section: the `personalTokens` namespace (about 2.9 KB for
  `en` and `es`), the copy's `personalTokens` section labels (about 0.55 KB) and the two audit verbs' labels; the
  `PersonalToken` ability rule is the rest. Tried first: the input's description is gone (it also failed the
  contrast check), and the refusal copy is short; no catalog namespace can be left out of the demo today, since the
  framework's catalog is imported whole. 1233000 is 3.00% over 1197092 (35908 bytes of room), and below the unpruned
  demo, about 1336000 (1197092 plus the 139109 bytes the Mantine pruning reports removing from the stylesheet).
- **2026-12-14, 1161000 → 1194000**, for the guided tour's changes (`int-tour-changes`, raised in its last slice,
  `tour-changes/s7-backdrop-scene`): this branch's one raise. The demo measured about 1149854 at v0.27.0 (fd40226d), where
  the branch was cut, and 1159529 at the end: 1154249 after the bar alone moving a tour (#664) and the press timing
  (#672, #670), the largest part; 1155048 after the light's settle (#734); 1156002 after the cards as frames (#677);
  1157264 after the replay fixes and the home link; and 1159529 after the one held backdrop and the switch scene (#674,
  #678, #679), +2265 of it. Tried first: nothing new is imported (the tiles' rows use the overlay's own media hook rather
  than `@mantine/hooks`), and the backdrop is a component of the stage, not a module. 1194000 is 2.97% over 1159529
  (34471 bytes of room), and below the unpruned demo, 1298638.
- **2026-12-12, 1126000 → 1161000**, for the tour's actor card and pace (`tour/s6-actor-pace`, on
  `int-tour-polish`): that branch's second raise, which is what this file's one-raise rule answers.
- **2026-12-12, 1092000 → 1126000**, for the tour's chrome (`tour/s1-chrome`, on `int-tour-polish`).
- **2026-12-11, 1065000 → 1092000**, after release 0.22.0 met the tour stage.
- **2026-12-10, 1035000 → 1065000**, for the audit list.
- **2026-12-04, 1002000 → 1035000**, for the second factor's step-up dialog.
- **2026-12-02, 942000 → 1002000**, merging v0.15.0 into the second-factor work.
- **2026-12-02, 890000 → 942000**, for the security page.
- **2026-12-02, 860000 → 890000**, for the people picker's second step (the second factor).
- **2026-11-17, 840000 → 874000 → 860000**: raised for React 19.3, then re-set the same day after Panda 2 shrank the
  demo.
- **2026-11-16, 950000 → 840000**, re-based when the Mantine pruning took about 129 KB of unused stylesheet out.

Before 2026-11-16 the history was the header of a script that is gone; the decision log's entry "The showcase's demo
size budget history, moved out of `scripts/check-demo-size.mjs`" keeps it.
