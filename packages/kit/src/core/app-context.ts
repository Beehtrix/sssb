import type * as serverSeam from '@sssb/app-config/server'

/**
 * The type of what the app's server-only seam (`src/app-config/server.ts`) exports as `appContext`: the app's own
 * server-side services, which SSSB's runners hand to its personal-data hooks and job handlers as `context.app`
 * (safeinsights/sssb#885). `undefined` when the seam exports none. Read from the seam's type alone, so a module the
 * browser bundles may name it without loading the seam.
 */
export type AppContext = typeof serverSeam extends { readonly appContext: infer C } ? C : undefined
