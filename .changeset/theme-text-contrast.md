---
'@sssb/kit': minor
---

### Text in every theme color clears 4.5:1, and the conformance suite checks your app's themes

**Kind.** seam

**Action.** required

**What changed.** Links, `c="<color>"` text and outline, light and subtle buttons and badges now clear WCAG AA's
4.5:1 in every theme color, and 7:1 where the reader's system asks for more contrast (`prefers-contrast: more`), or
on a background where no text reaches 7:1, the most black or white reaches there (5.46:1 on Mantine's hover for a light
`dark` control):

- `getTenantTheme` (`@sssb/kit/theme`) derives darker text colors where Mantine's fall short, as plain data on the
  theme (`theme.other.sssbText`). That is green, lime, yellow and orange as text, and light and subtle hover text in
  red, violet, indigo and blue.
- The new `ThemeProvider` (`@sssb/kit/components/theme-provider`) writes them over Mantine's CSS variables. It also
  outlines the states forced colors would hide: a select's highlighted option, a segmented control's chosen segment,
  a switch. Filled controls look as before.
- Three conformance checks are new or grow:
    - `theme-contrast` computes every one of those pairs for the theme with no tenant and each seed tenant's, and names
      each control below its minimum;
    - `theme-provider` fails a module of `src` that names Mantine's `MantineProvider`, and an app that imports SSSB's
      provider nowhere;
    - `theme-tokens` now also fails a seed tenant's `themePrimaryColor` or `themeRadius` that SSSB does not take.
- An input's error message is red's text color, and SSSB's screens' saved messages and notification times are darker.
- `ThemeProvider` takes your own `cssVariablesResolver` and merges it over SSSB's.
- The identity seam takes an optional `themeOverride`, your own Mantine theme settings in plain data, which
  `getTenantTheme` merges over SSSB's and the check reads.

**To adopt.** Render `ThemeProvider` where your locale layout and static demo render `MantineProvider` (the scaffold
change in this release). Move any theme settings your layout merges into `getTenantTheme`'s result into
`export const themeOverride = { ... }` in `src/app-config/identity.ts`. If `theme-contrast` fails, it names the control
and the color: change the override, or opt out with a reason. Your tenants on green, lime, yellow or orange see darker
links and outline, light and subtle text.

**Now deletable.** A wrapper that merges your own settings into `getTenantTheme`'s result in the layout.
