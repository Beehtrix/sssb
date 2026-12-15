---
'@sssb/kit': minor
---

### Text on filled buttons and badges clears 4.5:1 in every theme color

**Kind.** none

**Action.** none

**What changed.** `getTenantTheme` (`@sssb/kit/theme`) gave every filled control white text on shade 8, which is
below WCAG AA's 4.5:1 for six of the colors a tenant or `params.ui.theme` may set. It now turns on Mantine's
`autoContrast` with the threshold at AA's crossover for white text, and moves cyan's and teal's two darkest shades one
step darker. On green, lime, yellow and orange, a filled button, badge or action icon now carries black text on
the same fill, and a checked checkbox a black mark. Cyan and teal fill one shade darker, still with white text, and their
links and outline, light and subtle buttons darken with it. A filled control named in one of those colors (an orange
badge) changes the same way in every theme. The other eight colors look as before. A select's highlighted option,
which Mantine's stylesheet painted white on the primary whatever the theme said, now takes the same text as a filled
button.

**To adopt.** Nothing to do unless your theme or a tenant's is cyan, teal, green, lime, yellow or orange: look over
your screens in it, since filled controls change as above (the generated app's first tenant is teal). If your app sets
its own `primaryShade`, `autoContrast`, `luminanceThreshold`, a `colors` entry, or `--mantine-color-white` in a
select's `option` styles over SSSB's theme, take it out, or check its contrast yourself.
