import * as identitySeam from '@sssb/app-config/identity'
import { type PersonalTokenCap, parsePersonalTokenCap } from './personal-token-cap'

/** Where an app declares its cap for SSSB to read: the identity seam's optional `personalTokens` export. */
export const SEAM_PERSONAL_TOKENS_WHERE = "the identity seam's `personalTokens` (src/app-config/identity.ts)"

/**
 * The cap the app declares, as the identity seam's optional `personalTokens` export says (`params.auth.personalTokens`,
 * which an app keeps in `config/personal-tokens.ts` so the browser bundle can import it without the rest of its
 * parameters; the conformance suite's `personal-tokens` check holds the two equal). Read by every mint on the server,
 * in every mode (`issuePersonalToken`), and by the static demo's token twin. With no export, SSSB's own cap.
 *
 * Looked up rather than imported by name, and asked with `in` first, as the ports are (./app-ports.ts): a test's mock of
 * the seam throws on reading a key it does not return.
 */
export function declaredPersonalTokenCap(): PersonalTokenCap {
    return parsePersonalTokenCap(
        'personalTokens' in identitySeam ? (identitySeam as Record<string, unknown>)['personalTokens'] : undefined,
        SEAM_PERSONAL_TOKENS_WHERE,
    )
}
