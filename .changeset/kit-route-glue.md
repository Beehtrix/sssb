---
'@sssb/kit': patch
'@sssb/create': patch
'@sssb/tools': patch
---

### The session routes, the Simulator route and their client glue come from the kit

**Kind.** scaffold

**Action.** optional

**What changed.** The route handlers and client glue every app used to carry a copy of now ship in `@sssb/kit`, and
the generated app mounts them with one line each, as it mounts team management's and personal data's. The routes:
`switchTeamPOST` and `signOutPOST` (`@sssb/kit/server-lib/session-handlers`), `devSignInPOST` and `acceptInvitePOST`
(`@sssb/kit/server-lib/simulated-session-handlers`, 404 outside simulated mode), and `simulatorGET` and
`simulatorPOST` (`@sssb/kit/server-lib/simulator-routes`). The glue: `SimulatedSignInPicker` and
`SimulatedAccountRefused` (`@sssb/kit/components/auth/simulated-sign-in`), `SimulatedSecurityScreen`
(`@sssb/kit/components/auth/simulated-security-screen`, which also takes the screen's layout keys, `headingId`
included), `useStepUp` (`@sssb/kit/components/auth/step-up`), and the static demo's entry, `StaticDemo` and
`staticDemoMessages` (`@sssb/kit/demo-static/entry`). Each route passes the authorization check by the framework's
exemption for its path, judged on the kit's body; mounted where no exemption's gate holds, it fails, as before. Your own copies keep
working: nothing that exists changed.

**To adopt.** Replace each route file's body with its line:

```ts
// src/app/api/auth/org/route.ts
export { switchTeamPOST as POST } from '@sssb/kit/server-lib/session-handlers'
// src/app/api/auth/signout/route.ts
export { signOutPOST as POST } from '@sssb/kit/server-lib/session-handlers'
// src/app/api/auth/dev-signin/route.ts
export { devSignInPOST as POST } from '@sssb/kit/server-lib/simulated-session-handlers'
// src/app/api/auth/accept-invite/route.ts
export { acceptInvitePOST as POST } from '@sssb/kit/server-lib/simulated-session-handlers'
// src/app/api/simulator/[...path]/route.ts
export { simulatorGET as GET, simulatorPOST as POST } from '@sssb/kit/server-lib/simulator-routes'
```

In `src/app/[locale]/signin/page.tsx`, render `SimulatedSignInPicker` where you rendered `PickerGlue` and
`SimulatedAccountRefused` where you rendered `RefusedGlue`, with the same props. In
`src/app/[locale]/(account)/security/page.tsx`, render `SimulatedSecurityScreen` where you rendered `SecurityGlue`.
Import `useStepUp` from `@sssb/kit/components/auth/step-up` wherever you imported it from `../../step-up-glue`. In the
static demo, `src/demo-static/messages.ts` becomes `export const MESSAGES = staticDemoMessages({ en: enApp, es: esApp })`
and `src/demo-static/main.tsx` renders
`<StaticDemo app={StaticDemoApp} messages={MESSAGES} />` in place of its own `Root`. A route
whose behaviour you changed stays yours: keep it, and it is judged on its own body as before.

Three of the generated app's tests import what this deletes or read what it changes; update them with it, or the app
stops typechecking:

- `src/app/[locale]/signin/page.test.tsx`: import `SimulatedSignInPicker` and `SimulatedAccountRefused` from
  `@sssb/kit/components/auth/simulated-sign-in` in place of `./picker-glue` and `./refused-glue`, and expect them where
  it expected `PickerGlue` and `RefusedGlue`.
- `src/app/[locale]/(account)/security/page.test.tsx`: import `SimulatedSecurityScreen` from
  `@sssb/kit/components/auth/simulated-security-screen` in place of `./security-glue`, and expect it where it expected
  `SecurityGlue`.
- `src/demo-static/messages.test.ts`: `staticDemoMessages` returns `Partial<Record<Locale, MessageTree>>`, so read a
  locale's catalog as `MESSAGES[locale]!`.

**Now deletable.** A route under `src/app/api/auth/` (`org`, `signout`, `dev-signin`, `accept-invite`) or
`src/app/api/simulator/[...path]/` whose body is SSSB's copy, and its colocated `route.test.ts` (the kit tests the
handler); `src/app/[locale]/signin/picker-glue.tsx` and `refused-glue.tsx`;
`src/app/[locale]/(account)/security/security-glue.tsx` and its test; `src/app/[locale]/step-up-glue.tsx`; in
`src/demo-static/main.tsx`, the hand-built `Root` with its next-intl and time-zone providers; and the
`readJsonObject` re-export in `src/app/api/respond.ts` once no route imports it from there (the generated app's Items
route imports it from `@sssb/kit/server-lib/route-respond`, so `knip` finds it unused after `sssb remove-items`).
