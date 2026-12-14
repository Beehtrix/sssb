---
'@sssb/create': patch
---

### The starter's header name links home

**Kind.** scaffold

**Action.** optional

**What changed.** The starter's header shows its product name as a link: on the server to the dashboard, in the static
demo to the welcome screen. The frame component takes `homeHref` from its props and
passes it to `AppHeader`, and the server's frame glue passes `/${locale}/dashboard`. The starter's page-frame specs check
the link in both hosts: reached by Tab, and it goes home.

**To adopt.** A workspace generated earlier keeps its header as it was. To take the link, do the same in your app: in
your frame component, destructure `homeHref` from `AppFrameProps` and pass it to `AppHeader`
(`{...(homeHref === undefined ? {} : { homeHref })}` where `exactOptionalPropertyTypes` is on), and in your frame glue
pass your dashboard's path as `homeHref`. The static demo's shell passes its own.
