/**
 * The fixture's server-only seam module (ADR-0012): what SSSB asks an app on the server alone. EMPTY REGISTRATION: the
 * fixture runs the provider's organizations, where the people directory asks no rule, and its tests mock the module
 * (`packages/kit/src/adapters/people-directory-rule.test.ts`), as they mock the abilities seam's rule.
 */
export {}
