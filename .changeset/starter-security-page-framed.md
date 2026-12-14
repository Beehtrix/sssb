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
  which no longer holds where the person was going. A signed-in person without one sees no Continue, as before. A
  `returnTo` naming the security page itself counts as none. A pending person who arrives with none is sent back to
  the page with the dashboard as theirs, so the address carries it; a locale whose dashboard path that check refuses
  is answered not-found.
- `authz-exemptions.mjs` names `frameGlueProps` where it named `findTenant` for the locale layout.

**To adopt.** A workspace generated earlier keeps its security page bare. To take the frame, do the same: move the
parts the `(protected)` layout builds into a helper you also call from your `(account)` layout, without any `redirect`,
and have that layout return the page as it is when `auth.getCurrentUser()` answers nobody. Pass `continueTo` from the
security page (`sameOriginPath(returnTo)`, for a signed-in person only) to `SecurityScreen` through your simulated-mode
glue (`(account)/security/security-glue.tsx` takes a `continueTo` prop), and to `RealPendingSecurityScreen` in real
mode; and send a pending person who arrives with no `returnTo` on your origin (or one naming the security page
itself) back to the page with the dashboard as theirs (`?returnTo=/<locale>/dashboard`), so the address carries the
way on across that remount. Change the exemption
for the layout's URL to name the helper in place of what it read before. The scan counts the helper by name and does
not read it, so copy `(protected)/frame-glue-props.test.tsx` from a newly generated app too: it pins every name the
helper imports and its one use of `auth`, and fails if a read is added there. `(account)/layout.test.tsx` and the
specs `tests/page-frame.ts`, `tests/e2e/page-frame.spec.ts`, `tests/e2e/security.spec.ts` and
`tests/e2e/second-factor-required.spec.ts` show the new behaviour in a generated app. Run `pnpm exec sssb doctor` and
your conformance suite.
