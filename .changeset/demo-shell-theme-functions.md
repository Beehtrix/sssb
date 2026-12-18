---
'@sssb/kit': patch
'@sssb/create': patch
---

### The static demo takes an app's theme functions again, and an overlays slot

**Kind.** scaffold

**Action.** optional

**What changed.** Since 0.32 the static demo's `DemoShell` renders the theme provider itself, and theme parts an app
wrote as functions or class maps were lost there: a `variantColorResolver`, a component's `vars` function, `classNames`
from a CSS module. `DemoShell` now takes them as `themeOverride`, merged over the identity seam's `themeOverride` by
`getTenantTheme(tenantSlug, { override })` before the text colours are derived, so the tenant's tokens still re-theme
the page. It also takes `overlays`, one node rendered inside its theme provider on every screen, and the guide's UI
topic names the z-index bands SSSB's layers use.

**To adopt.** If your static demo lost theme functions in 0.32, pass the object that holds them, defined once at module
level, to `DemoShell` as `themeOverride`. Move an overlay you rendered beside the demo (a toast region) into
`overlays`, and keep its z-index below 1000.

**Now deletable.** A second provider wrapped around the static demo to carry theme functions, or an overlay rendered
outside `DemoShell` with a theme of its own.
