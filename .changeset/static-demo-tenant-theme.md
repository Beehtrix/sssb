---
'@sssb/kit': patch
'@sssb/create': patch
---

### The static demo re-themes when the signed-in person's tenant changes

**Kind.** scaffold

**Action.** optional

**What changed.** `DemoShell` (`@sssb/kit/demo-static/shell`) renders SSSB's `ThemeProvider` itself, with
`getTenantTheme` of the signed-in person's tenant, and the deployment's theme while nobody is signed in (or while their
session still owes a second factor), as the server's locale layout does. Becoming a person of another tenant in the
Simulator now re-themes the static demo; before, it kept the theme the page loaded with. The shell's new optional
`themeProvider` prop passes the provider's other props (an app's own `cssVariablesResolver`, a style nonce). The
generated app's `src/demo-static/main.tsx` no longer wraps the demo in a provider of its own.

**To adopt.** In `src/demo-static/main.tsx`, remove the `ThemeProvider` around `StaticDemoApp`, and its
`@sssb/kit/components/theme-provider` and `@sssb/kit/theme` imports (with the entry on the session routes and their
glue, `main.tsx` renders `StaticDemo` and has none). Pass any other prop you gave that provider (a
`cssVariablesResolver`, a nonce) to `DemoShell` as `themeProvider`: the shell's own provider is the inner one, so from
this release its context (a nonce, a colour-scheme manager) wins over an outer provider's, and an outer resolver's
variables hold only where the shell's sets none of the same.

**Now deletable.** A `ThemeProvider` (or `MantineProvider`) wrapped around the static demo's app in its entry module.
