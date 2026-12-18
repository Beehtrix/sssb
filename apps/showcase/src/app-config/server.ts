/**
 * The app's server-only seam module (ADR-0012): what SSSB asks the app on the server alone, so it may read what the
 * browser must never hold, the deployment's parameters (`../../config/params.ts`) and modules that load server code.
 * Nothing the browser bundles imports it, unlike `./abilities.ts`, which the browser bundles too.
 *
 * Optional exports, each found by lookup:
 * - `peopleDirectoryRecords` (`PeopleDirectoryRule`, `@sssb/kit/core/people-directory`): under a fixed org source, a
 *   person the people directory records, beside the abilities seam's rule of the same name. Name people by `userId`,
 *   from your deployment's parameters or your own data (`ctx.db`), never by address.
 *
 * EMPTY REGISTRATION: the showcase runs the provider's organizations, where the directory asks no rule.
 */
export {}
