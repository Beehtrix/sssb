# Theme functions are a `ThemeProvider` prop the app passes from client code, on both hosts

2026-12-18 · `feat/theme-functions-seam` · safeinsights/sssb#945

The theme is plain data so that it can live in `params.ui.theme` and a tenant's record and cross from the server layout
to the client provider. The parts of an app's theme that are functions or class maps (a `variantColorResolver`, a
component's `vars` or `styles` function, `classNames`) cannot, so an app adopting 0.32's `ThemeProvider` moved them to a
stylesheet, and since #105 the static demo lost them altogether. safeinsights/sssb#946 (PR #954, not yet released) gave
`DemoShell` a `themeOverride` prop for the demo alone; this replaces it before any release, so one API ships.

- **`ThemeProvider`'s `themeFunctions`, which it merges itself**, by the merge `getTenantTheme` uses
  (`packages/kit/src/theme-functions.ts`, apart from `theme.ts`, which reads the seed): a component's `styles` function
  is composed over SSSB's `styles` object for it (the combobox options' contrast fix), as in #954. The merge runs after
  the text colours are derived, which come from colours and shades, kept in the seam's `themeOverride`. The app passes
  the functions from client code of its own: on the server a client glue the locale layout renders around its
  children, in the static demo `DemoShell`'s existing `themeProvider` prop, now typed with `ThemeProvider`'s props.
- **Not the identity seam.** The first cut exported `themeFunctions` from the identity seam and let the provider read
  it; review round 1 found that the seam is also evaluated in server components (the theme, `core/locale` through
  routing) and in the proxy, where Mantine's components are client references: `Button.extend(...)`, the natural way
  to write a component's part, throws "Cannot access Button.extend on the server" as the module loads, so every page
  would fail; a CSS module imported for `classNames` would land in the proxy's bundle too. **Not a new seam module
  either**: a required module fails every existing app's build on upgrade, and nothing in SSSB's tooling makes one
  optional.
- **Contrast coverage, the issue's open question.** The check cannot read a function, so the app passes the same object
  to the conformance suite (`themeFunctions`) with its own variants' names (`themeVariants`), as it passes
  `appContext`. The check builds each rendered theme with them merged, and asks the theme's resolver, not Mantine's
  default, for every colour's filled, outline, light and subtle controls, the hover text from the resolver's
  `hoverColor` where it gives one (as Mantine's button paints it), at the minimum each control kind has (4.5:1, and 7:1
  as text under more contrast for outline, light and subtle: an app's resolver does not lower the bar). The named
  variants are asked for in every colour, at rest and on hover, at 4.5:1, the bar of Mantine's filled controls, whose
  kind an app's variant most resembles. An answer without a text, a background or a hover fails the check, naming the
  variant and the colour; one the check cannot read a colour from (a gradient, `currentColor`) is left out in that
  colour rather than failing every other proof of the theme. A button with no colour of its own is judged too (review
  round 2): Mantine paints it with the resolver's filled text for the primary on the primary's own fill variables,
  which an app's resolver need not match. A variant the app uses and does not name, and a `vars` or `styles` function that sets
  colours, are not judged: neither can be called without the component.
- **The overlays slot from #954 stays**, unchanged.
- **Held by** `packages/kit/src/theme-functions.test.ts` (the merge, a `styles` function over SSSB's),
  `packages/kit/src/demo-static/shell-theme.test.tsx` (the functions reach a button in the demo, the tenant's tokens
  hold), `packages/kit/src/testing/conformance/theme-contrast.test.ts` (the app's resolver judged for Mantine's
  variants, a hover text and a named variant; an unanswered name refused; the check run with the suite's options), and
  each app's `src/demo-static/theme-functions.test.tsx` (the functions on both hosts: around a page as a client glue
  renders the provider, and in the static demo, with an overlay in the shell's theme). Each was seen red with its line
  removed.
