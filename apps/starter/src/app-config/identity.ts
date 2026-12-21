import type { Locale } from '@sssb/kit/core/locale'

/**
 * Host identity — the app half of the seam the framework reads its slug through.
 *
 * `APP_SLUG` is the ONE value an adopter changes to rename the app's mechanical identity: session and
 * viewpoint cookies, the fake-auth JWT issuer, the service-token audience, outbound webhook header
 * names, and the infra resource names. See `config/app.ts` for the collision-risk doctrine.
 */
export { APP_SLUG } from '../../config/app'
/**
 * The deployment's theme tokens (`params.ui.theme`), which SSSB's `getTenantTheme` looks up here by name.
 */
export { theme as themeTokens } from '../../config/theme'
/**
 * Which of SSSB's optional ports the app uses (`params.ports`), which SSSB's simulated world reads here, so it leaves out
 * a port the deployment declares `none` (the static demo, for now, only storage).
 */
export { ports } from '../../config/ports'
/**
 * The cap on a person's live personal API tokens in a team (`params.auth.personalTokens`), which SSSB's mints apply,
 * on the server and in the static demo alike.
 */
export { personalTokens } from '../../config/personal-tokens'
/**
 * The languages the app serves, in the order a person is offered them, and the one a request with none is given. Each
 * needs the app's catalog (`messages/<locale>.json`) and is one SSSB ships its own copy in (`SUPPORTED_LOCALES`). With
 * one locale the language field and the Simulator's language switch are not shown.
 */
export const locales: readonly Locale[] = ['en', 'es']
export const defaultLocale: Locale = 'en'
