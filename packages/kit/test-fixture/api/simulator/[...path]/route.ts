/**
 * FIXTURE ROUTE — SCANNED, NEVER SERVED. See ../../dockets/route.ts for what this tree is.
 *
 * THIS FILE backs the cross-site guard's `simulator/[...path]/route.ts` entry (`MUTATION_GUARD` in
 * @sssb/kit/authz/route-policy.ts) with the kit's own Simulator catch-all, as every app mounts it
 * (safeinsights/sssb#114): its handlers (@sssb/kit/server-lib/simulator-routes) open with the simulated-mode 404 and
 * load SSSB's `simulatorApi`, which runs the guard itself, with `import()` after it, where the scan cannot follow. So
 * the POST, which does not open with the guard, passes only by that entry.
 */
export { simulatorGET as GET, simulatorPOST as POST } from '@sssb/kit/server-lib/simulator-routes'
