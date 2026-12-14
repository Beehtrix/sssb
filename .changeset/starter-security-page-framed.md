---
'@sssb/create': minor
---

### The starter frames the security page for a person who is signed in

**Kind.** scaffold

**Action.** optional

**What changed.** A person who is signed in now sees the security page inside the app's page frame, with its header and
user menu, on the server as in the static demo. A session pending a second factor still gets the bare page, as before.
In both of the starter's server layouts:

- `src/app/[locale]/(account)/layout.tsx` frames the page when `auth.getCurrentUser()` answers a person, and returns
  the page as it is otherwise. It never redirects, so the conformance suite's `second-factor-page` check still holds it.
- `src/app/[locale]/(protected)/frame-glue-props.tsx` is new: it builds what the frame is given (the person's teams,
  their tenant's name, the user menu), and the `(protected)` layout uses it too.
- The security page passes `continueTo` to the screen for a signed-in person who arrives with a `returnTo` on your
  origin, since a pending session that passes its factor then sees the frame appear around a page that mounts again,
  which no longer holds where the person was going. A signed-in person without one sees no Continue, as before.
- `authz-exemptions.mjs` names `frameGlueProps` where it named `findTenant` for the locale layout.

**To adopt.** A workspace generated earlier keeps its security page bare. To take the frame, do the same: move the
parts the `(protected)` layout builds into a helper you also call from your `(account)` layout, without any `redirect`,
and have that layout return the page as it is when `auth.getCurrentUser()` answers nobody. Pass `continueTo` from the
security page (`sameOriginPath(returnTo)`, for a signed-in person only) to `SecurityScreen`, and to
`RealPendingSecurityScreen` in real mode. Change the exemption for the layout's URL to name the helper in place of
what it read before. Run `pnpm exec sssb doctor` and your conformance suite.
