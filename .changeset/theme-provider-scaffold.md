---
'@sssb/create': minor
---

### The layout and the static demo render SSSB's `ThemeProvider`

**Kind.** scaffold

**Action.** required

**What changed.** The generated app's locale layout (`src/app/[locale]/layout.tsx`) and static demo
(`src/demo-static/main.tsx`) render `ThemeProvider` from `@sssb/kit/components/theme-provider` in place of Mantine's
`MantineProvider`, with the same theme. It is what writes SSSB's text colors and its stylesheet for more contrast and
forced colors.

**To adopt.** In both files, drop `MantineProvider` from the `@mantine/core` import, add
`import { ThemeProvider } from '@sssb/kit/components/theme-provider'`, and rename the element:

```tsx
<ThemeProvider theme={theme}>…</ThemeProvider>
```

The conformance suite's `theme-provider` check fails while any module of `src` names `MantineProvider`. If your layout
passed Mantine's provider a `cssVariablesResolver`, pass it to `ThemeProvider` instead.
