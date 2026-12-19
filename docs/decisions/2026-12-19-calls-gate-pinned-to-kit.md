# A framework exemption's calls gate is the kit's function, by its file

2026-12-19 · `fix/authz-calls-gate` · safeinsights/sssb#1001, safeinsights/sssb#1013

A framework exemption whose gate is a `calls` gate matched its callee by name, from any module (`gateName`), so an app's
route at `cli-login/token/route.ts` calling a `redeemCliLoginCode` of its own was exempt from `authorize(...)`; the same
held for every framework `calls` gate (`profile/route.ts`, `analytics/page-view/route.ts`, `auth/org/route.ts`,
`auth/signout/route.ts`, `auth/accept-invite/route.ts`, and the device login's `cli-login/device/route.ts` and
`cli-login/device/token/route.ts`, which safeinsights/sssb#108's phase 3 added with by-name gates on the same day; the
merge pins them as it pins the trade, to the unpublished `src/server-lib/device-login.ts`).

- **Each framework callee is pinned to a file of the kit and the name it exports there** (`KitCallee` in
  `packages/kit/src/authz/route-scan.ts`: `{ kitFile, name, member? }`). A call counts when its head is a value import
  that lands, by the rule `sameModule` already applies to `authorize`, on that file of the `@sssb/kit` the app resolves:
  a bare specifier only through the kit's `exports` map, and a relative one by its own path, counted only when it is
  written in a file of the kit's own package directory (stricter than `sameModule`), so an app's relative path into the
  kit's files through its `node_modules` counts nothing. The name is the export's, so a
  local alias or a namespace import of the module counts; a barrel of the app's that re-exports it is the barrel.
- **The pin is the kit's source path (`src/server-lib/cli-login.ts`), not a published subpath.** The redeeming
  function's module is not published, and publishing it only to name it in a gate would widen the kit's surface for
  the scan's sake. Since no import of that module an app writes counts (an app whose tsconfig `paths` send `@sssb/kit/*` to the kit's source can import it, and the call still counts nothing), the only route that reaches it is SSSB's own
  `cliLoginTokenPOST`, re-exported: what #1013 proposed as "a one-line re-export the scan follows", reached by pinning
  rather than by a new gate kind. `auth`, `analytics` (`src/adapters/index.ts`) and `acceptInvite`
  (`src/adapters/fake/auth.ts`) are pinned the same way.
- **An app's own `calls` gates stay by name.** They name the app's own calls, which have no kit file; an app entry with a
  pinned callee is refused (`appExemptionsFrom`), so the kit-path vocabulary stays the framework's.
- **The fixture's `profile` and `analytics/page-view` routes import SSSB's own `auth` and `analytics`** from
  `@sssb/kit/adapters/index` (one of the fixture's preset operations already imports that registry). The stand-ins'
  `auth.updateProfile` and `analytics` are gone, since a stand-in is now a look-alike, as it became for
  `withServiceCaller` in safeinsights/sssb#942; the stand-in `auth` keeps `requireUser` for the assistant route.
- **Rejected: a new gate kind for "the route re-exports this kit handler".** It would have closed `cli-login/token` and
  `accept-invite` only, left the four port-call gates matched by name, and added a kind every consumer of the policy
  learns.
- **What it does not prove**, as before: the KIND of route. A route at `profile/route.ts` that also writes something
  else after `auth.updateProfile` passes. The pin reads the call as written, not the value it reaches at run time: SSSB's
  `auth` and `analytics` are objects, so a route that assigns a function of its own to `auth.updateProfile` before
  calling it passes (code written to fool the scan, outside ADR-0012's threat model), where `authorize`, an imported
  function, cannot be swapped that way.
