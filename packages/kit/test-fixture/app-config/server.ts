/**
 * The fixture's server-only seam module (ADR-0012): what SSSB asks an app on the server alone.
 *
 * - `peopleDirectoryRecords`: not exported. The fixture runs the provider's organizations, where the people directory
 *   asks no rule, and its tests mock the module (`packages/kit/src/adapters/people-directory-rule.test.ts`), as they
 *   mock the abilities seam's rule.
 * - `appContext`: the fixture's own server-side services, which SSSB hands its personal-data hooks and job handlers as
 *   `context.app` (`packages/kit/src/adapters/server-seam.test.ts`). A stand-in for an app's port registry, with
 *   nothing to load, so that SSSB's code compiles against a seam that exports one.
 */
export const appContext = {
    docketClerk: { stamp: (docketId: string): string => `stamped:${docketId}` },
}
