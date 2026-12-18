---
'@sssb/kit': patch
'@sssb/create': patch
---

### Theme functions on both hosts, and an overlays slot in the static demo

**Kind.** seam

**Action.** optional

**What changed.** The parts of an app's theme that are functions or class maps (a `variantColorResolver`, a
component's `vars` or `styles` function, `classNames`) cannot cross from the server layout to the client provider as
data, and since 0.32 the static demo's `DemoShell` renders the provider itself, so they were lost there. SSSB's
`ThemeProvider` now takes them as `themeFunctions` and merges them over the theme it is handed; a component's `styles`
function is merged over SSSB's styles for that component, so a select's highlighted option keeps its contrast.
`DemoShell` passes them on through `themeProvider`. The conformance suite takes the same object as `themeFunctions`,
and the app's own variant names as `themeVariants`: the `theme-contrast` check then asks the app's resolver for
Mantine's variants (a hover text it sets included) and for each named variant in every colour. `DemoShell` also takes
`overlays`, one node rendered inside its theme provider on every screen, and the guide's UI topic names the z-index
bands SSSB's layers use.

**To adopt.** Define the function and class-map parts of your theme once in a `'use client'` module of your own
(`export const themeFunctions: MantineThemeOverride = { variantColorResolver, components: { Button: Button.extend({ vars }) } }`),
never in a seam module, which the server and the proxy also load. Render `ThemeProvider` with them from a client glue
around your locale layout's children (`<ThemeProvider theme={theme} themeFunctions={themeFunctions}>`), pass them to
`DemoShell` as `themeProvider={{ themeFunctions }}`, and to `conformanceSuite` as `themeFunctions`, with your own
variants as `themeVariants`. Move an overlay you rendered beside the static demo (a toast region) into `DemoShell`'s
`overlays`, and keep its z-index below 1000.

**Now deletable.** A merge of theme functions of your own over the layout's theme, a stylesheet that stood in for a
variant resolver or a `vars` function, and a second provider around the static demo.
