---
'@sssb/kit': patch
'@sssb/create': patch
---

### Theme functions on both hosts, and an overlays slot in the static demo

**Kind.** seam

**Action.** optional

**What changed.** The parts of an app's theme that are functions or class maps (a `variantColorResolver`, a
component's `vars` or `styles` function, `classNames`) cannot cross from the server layout to the client provider as
data, and since 0.32 the static demo's `DemoShell` renders the provider itself, so they were lost there. The identity
seam now takes them as the optional `themeFunctions` export, which SSSB's `ThemeProvider` merges over the theme it is
handed, on the server and in the static demo alike; a component's `styles` function is merged over SSSB's styles for
that component, so a select's highlighted option keeps its contrast. The optional `themeVariants` export names the
app's own variants, and the conformance suite's `theme-contrast` check now asks the theme's resolver (the app's, where
it has one) for Mantine's variants and for each named variant in every colour. `DemoShell` also takes `overlays`, one
node rendered inside its theme provider on every screen, and the guide's UI topic names the z-index bands SSSB's
layers use.

**To adopt.** Move the function and class-map parts of your theme into `src/app-config/identity.ts`:
`export const themeFunctions: MantineThemeOverride = { variantColorResolver, components: { Button: Button.extend({ vars }) } }`,
and `export const themeVariants = ['danger'] as const` for your own variants. Remove any provider or merge of your own
that carried them. Move an overlay you rendered beside the static demo (a toast region) into `DemoShell`'s
`overlays`, and keep its z-index below 1000.

**Now deletable.** A client glue that merged theme functions over the layout's theme, a stylesheet that stood in for a
variant resolver or a `vars` function, and a second provider around the static demo.
