/**
 * The Simulator panel's server side, answered by SSSB's `simulatorApi` (404 outside simulated mode). This app's own
 * route files beside it win for their paths (Next routes a static segment before a catch-all): the dev ticker
 * (`ticker`), and what the Actors tab's drivers call (`actors/*`, `service-token`, `webhook-secret`), which SSSB's
 * host does not serve (safeinsights/sssb#152).
 */
export { simulatorGET as GET, simulatorPOST as POST } from '@sssb/kit/server-lib/simulator-routes'
