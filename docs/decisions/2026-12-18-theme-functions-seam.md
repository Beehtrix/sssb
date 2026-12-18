# Theme functions are an identity seam export that SSSB's provider merges on both hosts

2026-12-18 · `feat/theme-functions-seam` · safeinsights/sssb#945

The theme is plain data so that it can live in `params.ui.theme` and a tenant's record and cross from the server layout
to the client provider. The parts of an app's theme that are functions or class maps (a `variantColorResolver`, a
component's `vars` or `styles` function, `classNames`) cannot, so an app adopting 0.32's `ThemeProvider` moved them to a
stylesheet, and since #105 the static demo lost them altogether. safeinsights/sssb#946 (PR #954, not yet released) gave
`DemoShell` a `themeOverride` prop for the demo alone; this replaces it before any release, so one API ships.

- **The identity seam's optional `themeFunctions`, merged by `ThemeProvider` itself.** The provider is a client
  component on both hosts and the identity seam is already in the browser's bundle (client modules such as `core/locale` read it), so the merge
  happens where the theme renders and nothing crosses as data: no prop on `DemoShell`, no glue in the layout. The merge
  lives in its own module (`packages/kit/src/theme-functions.ts`), apart from `theme.ts`, which reads the seed and would
  put it in the browser's bundle of a real deployment. It runs after the text colours are derived: they come from
  colours and shades, which stay in the seam's `themeOverride`.
- **Not a new seam module.** A required module fails every existing app's build on upgrade; an optional export on the
  identity seam costs an app that has no functions nothing.
- **A component's `styles` function is composed over SSSB's `styles` object** for that component (the combobox
  options' contrast fix), as in #954; everything else follows Mantine's merge.
- **Contrast coverage, the issue's open question.** The `theme-contrast` check builds each theme the app renders with
  its `themeFunctions` merged, and asks the theme's resolver, not Mantine's default, for every colour's filled, outline,
  light and subtle controls, so a resolver that repaints Mantine's variants is judged as it paints them. An app's own
  variants cannot be found by reading a function, so the app names them in the seam's optional `themeVariants`, and the
  check asks the resolver for each, in every colour, at rest and on hover, at 4.5:1 (the bar Mantine's filled controls
  meet; their colours are the resolver's, which no contrast setting of SSSB's changes). A named variant the resolver
  answers no colours for fails the check, naming it. A variant the app uses and does not name is not judged; a
  `vars` or `styles` function that sets colours is not judged either, since it cannot be called without the component.
- **The overlays slot from #954 stays**, unchanged.
- **Held by** `packages/kit/src/theme-functions.test.ts` (the merge, a `styles` function over SSSB's),
  `packages/kit/src/demo-static/shell-theme.test.tsx` (the functions reach a button in the demo, the tenant's tokens
  hold), `packages/kit/src/testing/conformance/theme-contrast.test.ts` (an app resolver judged for Mantine's variants
  and for a named one; an unanswered name refused), and each app's `src/demo-static/theme-functions.test.tsx` (the
  functions on both hosts: around a page as the server layout renders it, and in the static demo, with an overlay in
  the shell's theme). Without the provider's merge, the app and shell tests go red.
