/**
 * The Simulator panel's server side on this app's own `pnpm dev`, answered by SSSB's `simulatorApi` (404 outside
 * simulated mode). A route file of this app's own beside it, `api/simulator/<name>/route.ts`, still wins for its path.
 */
export { simulatorGET as GET, simulatorPOST as POST } from '@sssb/kit/server-lib/simulator-routes'
