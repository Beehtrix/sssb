---
'@sssb/kit': patch
---

### SSSB's theme shows the hand cursor over clickable controls

**Kind.** none

**Action.** none

**What changed.** `getTenantTheme` sets Mantine's `cursorType` to `'pointer'`, so buttons, checkboxes, radios,
switches, chips and action icons show the hand cursor rather than Mantine's default arrow. An app that wants the arrow
sets `themeOverride: { cursorType: 'default' }` in its identity seam (`src/app-config/identity.ts`).
