---
'@sssb/kit': minor
'@sssb/create': minor
---

### The header's name can go home through the app's router, and a demo page can leave out the security screen's link

**Kind.** scaffold

**Action.** optional

**What changed.** `AppHeader` and `AppFrameProps` take an optional `onHome`, handed `homeHref` and called on an ordinary
press of the product's name (the primary button, no modifier key, nothing else has handled the click; Enter on the link
too), with the browser's own navigation prevented, so a server host can go home without loading the page again and an
app keeps what its page holds in memory. A press with a modifier key or another button (open in a new tab, a middle
click) stays the browser's, and with `homeHref` alone the link is the plain one it was. The starter's and the showcase's
glue pass their router's `push`. In the static demo, `kit.security()`, the shell's security screen an `appRoute` page
holds, takes `homeHref` in its options (`DemoShellSecurityOptions`): left out, the link back to the app leads to
`#/dashboard` as before; another address is used as given; `undefined`, given on purpose, leaves the link out, as a page
on the server does where the app's own header is already above it.

**To adopt.** Nothing is needed. To take the name home through your router, add `onHome` to your frame and pass it on
(`apps/<app>/src/components/app-frame.tsx` destructures `onHome` from `AppFrameProps` and gives it to `AppHeader`:
`{...(onHome === undefined ? {} : { onHome })}`), and have the glue pass your router's push
(`apps/<app>/src/app/[locale]/(protected)/frame-glue.tsx`: `const router = useRouter()`, then
`onHome={(href) => router.push(href as Route)}`, with `useRouter` from `next/navigation` and `Route` from `next`,
a cast typed routes need because the kit hands back the address it was given). A frame with a header of your own calls
`onHome` itself from the link's click. If your demo page holds `kit.security()` and takes the link off with
`cloneElement`, pass `{ homeHref: undefined }` in its options instead.

**Now deletable.** A `cloneElement` that takes `homeHref` off the demo's security screen, and a link home of your own
in the header that exists only to go through your router.
