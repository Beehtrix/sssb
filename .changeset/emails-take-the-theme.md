---
'@sssb/kit': patch
---

### SSSB's emails take the deployment's theme

**Kind.** none

**Action.** none

**What changed.** The invitation and notification emails, and the static demo's previews of them, drew their button in
a fixed blue (`#4c6ef5`) with a 6px radius, whatever `config/theme.ts` said. The button now takes the theme a signed-out
page renders (`getTenantTheme()`, `@sssb/kit/theme`): the primary color at SSSB's shade, the text color Mantine's
contrast picks for it, and the theme's radius in pixels. With no theme of your own the button changes too, to the
first seeded tenant's color, or SSSB's indigo at its darker shade. The conformance suite's `theme-tokens` check gains
a test that the emails draw their button in the app's theme; it fails only if SSSB's templates do not. The emails'
page, card and font stay SSSB's, and an app's `notificationEmailHtml` still replaces the notification email's HTML.

**To adopt.** Nothing. To see it, change `config/theme.ts` and send yourself an invitation in `pnpm dev`: the
Simulator's Mail tab shows the new button.

**Now deletable.** Nothing.
