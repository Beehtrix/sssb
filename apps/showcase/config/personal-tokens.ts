import type { PersonalTokenCapSetting } from '@sssb/kit/server-lib/personal-tokens'

/**
 * The cap on a person's live personal API tokens in one team, `params.auth.personalTokens` (./params.ts), which every
 * mint applies in its own transaction (the profile's, and the command-line and device logins').
 * Here, three live tokens a person in a team, the least recently used revoked to make room for a fourth.
 * - `maxLivePerPerson`: a whole number from 1 to 25, SSSB's own cap, which it can lower and never raise; left
 *   undefined, 25.
 * - `onCap`: what a mint at the cap does. 'refuse' (the default) answers 409 `too-many`; 'revoke-least-recently-used'
 *   makes the token and revokes the person's least recently used one in the team (by its last use, or when it was made
 *   for one never used), which their list then shows as revoked to make room.
 *
 * In a file of its own because the identity seam (`src/app-config/identity.ts`) hands it to SSSB as `personalTokens`,
 * and the static demo's browser bundle reads it there: importing `params` would put every parameter in it.
 */
export const personalTokens: PersonalTokenCapSetting = {
    maxLivePerPerson: 3,
    onCap: 'revoke-least-recently-used',
}
