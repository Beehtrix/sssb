---
'@sssb/tools': minor
---

### `staticDemoConfig({ tours: false })` leaves the tour engine out of a static demo

**Kind.** seam

**Action.** optional

**What changed.** The static demo's Vite preset takes a new option, `tours`. With `tours: false` the build resolves the
kit's tour engine (`@sssb/kit/demo-static/tour/use-tours`) to a stand-in that `@sssb/kit` ships beside it, which hands
the shell no Tours tab, as the engine does for an app with no tours, and no tour overlay. The engine is then out of the
single-file demo: about 72 KB of SSSB's starter. The default, `true`, keeps the engine, so nothing changes for an app
that does not set it. A tour registered while the option is set throws as the demo first renders, with a message
naming the option, so the option never drops a tour without a word. A build in which the engine is loaded anyway, or
never imported, fails.

**To adopt.** In an app whose `src/app-config/tours.ts` registers no tours, pass the option in `vite.demo.config.ts`:

```ts
export default staticDemoConfig({ appDir: __dirname, tours: false })
```

Remove it with your first tour (`/sssb:new-tour` says so).
