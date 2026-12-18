# The static demo takes an app's function-valued theme parts, and an overlays slot

2026-12-18 · `feat/demo-theme-functions` · safeinsights/sssb#946, safeinsights/sssb#944

Since safeinsights/sssb#105 (0.32) `DemoShell` renders the theme provider itself, and an app's entry module no longer
wraps the demo in one. Its `themeProvider` prop passed the provider's other props, but not `theme`, so the parts of an
app's theme that are functions or class maps were lost in the static demo: a `variantColorResolver`, a component's
`vars` function (`Button.extend({ vars })`), `classNames` from a CSS module. The identity seam's `themeOverride`
cannot carry them: it is plain data, because the server's layout hands the theme it builds to a client provider.

- **`getTenantTheme(tenantSlug, { override })`, and `DemoShell`'s `themeOverride`.** The override is merged after the
  seam's `themeOverride`, by the same merge, and before the text colours are derived, so in the demo it stands exactly
  where the seam's data does: its `primaryColor`, like the seam's, beats a tenant's, and a tenant's tokens hold
  otherwise. Not a `theme` key in `themeProvider`: that would replace the tenant's theme wholesale, and with it the
  re-theme #105 added and SSSB's text colours.
- **The server is documented, not changed.** A server layout cannot hand functions to a client component, so on that
  host the app's own client glue merges the same object over the theme the layout computed, with Mantine's
  `mergeThemeOverrides`, around `ThemeProvider`. That merge comes after the text colours are derived, the demo's
  before: the same theme for function and class-map parts, which derive no colour, and the guide sends colours and
  shades to the seam's data. A glue calling `getTenantTheme` itself would put the seed in the browser's bundle in a real
  deployment, so the guide does not suggest it.
- **A component's `styles` function is composed over SSSB's `styles` object**, not swapped for it: SSSB's base theme
  styles the highlighted option of ten combobox components (`WHITE_IS_CONTRAST`), and a function replacing that object
  would put white text back on a pale primary fill. What the function answers is merged over SSSB's, part by part.
  Mantine's own `mergeThemeOverrides` replaces it, so the guide's server recipe says to keep the `option` style.
- **The `theme-contrast` check does not see the override.** It holds the deployment's and each seed tenant's theme with
  the seam's data; a function cannot be evaluated without the component it styles. The guide says so.
- **`overlays`**, one node rendered at the shell's root inside its provider, after the page and the Simulator, on every
  screen (the shell has one return, signed out included). The guide's UI topic names the z-index bands: Mantine's own
  layers at 100 to 400, the Simulator and the demo badge at 1000, a running tour at 1100 to 1300.
- **Held by** `packages/kit/src/demo-static/shell-theme.test.tsx` (a resolver, a `vars` function and a class map reach a
  button; the tenant's tokens under the override; overlays inside the provider signed out and in, each seen red without
  its line) and a test in each app's `src/demo-static/theme-override.test.tsx`, against the app's own world and tokens, where an
  overlay with no provider of its own reads the shell's theme (#944's toast outlet).
- **Next:** safeinsights/sssb#945 replaces `themeOverride` with an identity seam export that SSSB's `ThemeProvider`
  merges on both hosts, before any release, so only one of the two ships.
