# Demo size budget

The static demo (`pnpm build:demo-static`) is one HTML file you can hand someone, and `pnpm check:demo-size`
fails if it grows past a byte budget. The number is the argument of `check:demo-size` in this app's
`package.json`, and it is this app's own: the command, `sssb check-demo-size` (from `@sssb/tools`), is SSSB's,
holds no number, and says what to look at first when the gate goes red.

## What this number is for

The starter ships it roomy on purpose, sized for an app's own screens and not as a pacing gate: about 100 KB of
room for your own screens over what the starter's demo measures, before it asks anything of you. It still fails on
gross bloat, and on the pruning of Mantine's stylesheet stopping: the number sits below what the starter's demo
measures with that pruning taken out (the history below has the numbers). Bloat in the framework of any size shows up
in SSSB's showcase first, which is why this one can be roomy. If you want a pacing gate, set the number to what your
app measures plus the headroom you want.

## How to change it

Re-set the number in `package.json` and add an entry under "Changes" below in the same commit: what grew or
shrank, by how much, and how much headroom you left on purpose. Newest first. The command is SSSB's and holds
no app's number, so this file is where the history lives.

## Changes

None yet: this app's own changes go here.

## How it started (SSSB's history for the starter)

Re-based 2026-12-13, down to 1070000, for leaving the tour engine out of the demo (`tours: false` in
`vite.demo.config.ts`, safeinsights/sssb#656). The starter's demo fell from 1041379 to 969019 bytes. The rule it had
kept, room to grow to the size of SSSB's showcase rounded up, could no longer hold with the other one: built with the
Mantine pruning taken out, the starter's demo is now 1110600 bytes, smaller than the showcase's 1141724, so a number
that size would no longer fail when the pruning stops. The rule is now room for an app's own screens, below the
unpruned build: 1070000 leaves 100981 bytes (9.4%) and sits 40600 bytes below the unpruned build. The guided tour's
fixes raised the number to 1150000 on their own line, in an entry dated the same day; whichever of the two merged
first, this number replaces that one, because what those fixes grew is mostly the engine this demo no longer carries.

Raised 2026-12-13, 1130000 → 1150000, for the guided tour's fixes (its light, cards, reveal, navigation guard and press
ring). The showcase's demo grew to 1143653 bytes, past the old number, so the number no longer kept its rule, room to
grow to the size of SSSB's showcase rounded up; the starter's demo is 1046685 (it was 1031755). 1150000 keeps the rule
and leaves 103315 bytes (9.0%). Built with the Mantine pruning taken out, the starter's demo is 1188266 bytes, over the
number, so it still sits below the unpruned starter.

Raised 2026-12-12, 1120000 → 1130000, for the guided tour's actor card and pace. The showcase's demo grew to 1128795
bytes, past the number, so the number no longer kept its rule, room to grow to the size of SSSB's showcase rounded up;
the starter's is 1031755. 1130000 keeps it and leaves 98245 bytes (8.7%). Built with the Mantine pruning taken out,
the starter's demo is 1173336 bytes, over the number, so it still sits below the unpruned starter.

Raised 2026-12-12, 1010000 → 1120000, for the guided tour's polish (its cut-out spotlight, its reveal and its
opening and switch scenes). The starter's demo grew to 1016579 bytes, past the number, and the showcase's to 1112292,
so the number keeps its rule, room to grow to the size of SSSB's showcase rounded up: 1120000 leaves 103421 bytes
(9.2%). Built with the Mantine pruning taken out, the starter's demo is 1158160 bytes, over the number, so it still
sits below the unpruned starter.

Raised 2026-12-04, 980000 → 1010000, for the required second factor. Since the last entry the starter's demo has
grown from 894972 to 927492 bytes, most of it (about 26 KB) the step-up dialog, and the showcase's to 1005535, which
is past this number, so the number no longer kept its rule, room to grow to the size of SSSB's showcase rounded up.
1010000 keeps it and leaves 82508 bytes (8.1%). Built with the Mantine pruning taken out, the starter's demo is
1069073 bytes, over the number, so it still sits below the unpruned starter.

Raised 2026-12-02, 920000 → 980000, merging v0.15.0 into the second-factor work. The two lines had each raised the
number from 840000 on their own (to 910000 for the personal-data screens, to 920000 for the security screen);
together they grew the starter's demo to 894972 bytes and the showcase's to 973006. The number keeps its rule, room
to grow to the size of SSSB's showcase rounded up: 980000 leaves 85028 bytes (8.6%). Built with the Mantine pruning
taken out, the starter's demo is 1039199 bytes and `check:demo-size` exits 1 on it, so the number still sits below
the unpruned starter.

Raised 2026-12-02, 840000 → 920000, for the security screen. The demo's second-factor screen, its QR code and the
sign-in step grew the starter's demo to 837465 bytes, 2535 under the old number (0.3%), which is no room for an
app's own screen. The number is again room to grow the starter to the size of SSSB's showcase's demo (915114 bytes),
rounded up. It leaves 82535 bytes (8.9%). Built with the Mantine pruning taken out (on 2026-12-02, after the release
review's fixes), the demo is 982538 bytes, and `check:demo-size` exits 1 on it, so the number still sits below the
unpruned starter; the pruned build was then 837321 bytes.

Raised 2026-12-01, 840000 → 910000, for the "Your data" card and the personal-data screens. The starter's demo grew 43284
bytes, 787159 to 830443: the profile's "Your data" section, the in-memory twin of erasing a person and of making their
copy (a `fflate` zip is about 9 KB of it), and the operators' screens that the demo mounts for an operator. The number
keeps its rule, room to grow to the size of SSSB's showcase rounded up: that demo measures 908454, so 910000 leaves
79557 bytes (8.7%) over the starter. (The fflate zip is about 9 KB of the growth, by the bundle's module sizes; whether the number still sits
below the unpruned starter was not re-measured.)

Raised 2026-11-17, 820000 → 840000, for React 19.3. React's own code grew the starter's demo 29331 bytes, from
727778 to 757109, and the showcase's by 29332, to 833906. The number above is room to grow the starter to the
size of SSSB's showcase, rounded up, and 820000 no longer was, so it moved to the showcase's new size rounded
up. It leaves 82891 bytes (9.8%), and it still sits below the unpruned starter (908510 bytes, which exits 1).

Re-based 2026-11-16, 880000 → 820000. Since the first commit (844820 bytes) the starter's demo had grown
10061 bytes, and a starter-derived app with one small screen sat at 99.3% of the budget. Per merge: demo
presets (jpslav/keel#26) +8706, the Simulator's people-and-orgs work (jpslav/keel#15) +769, actors that start with the page (jpslav/keel#16)
+388, the mechanical bundle (jpslav/keel#19) +198. Two things were removed:

- 3248 bytes were incidental. SSSB's four preset operation definitions were module-level constants, so valibot
  and four schemas rode in every app's bundle although the demo never validates a preset. They are built by
  function now, and `tests/tooling/static-demo-bundle.test.ts` holds it.
- 130247 bytes were Mantine's stylesheet. The apps import `@mantine/core/styles.css` whole, 273 KB for ~100
  components, of which the demo's bundle reaches 33. The static demo's build now drops every rule whose hashed
  class is in no shipped file (the Mantine pruning in `@sssb/tools`' Vite preset, which each app's
  `vite.demo.config.ts` uses):
  14-15% of the file.

What stays is the presets themselves: net of the trim about 5.5 KB on the starter, real code (the static
twin's replay, the operation registry, the seam module with `extends`) plus its copy and its tour.

`pnpm build:demo-static`, bytes: 844820 at the first commit, 854881 before the re-base, 721386 after it. The
budget is 820000, which leaves 98614 bytes (12.0%).

The budget went DOWN, so the bytes saved are not slack: they are the margin above, on purpose. If the pruning
or the lazy definitions regress, the number turns red, which is the point of it.
