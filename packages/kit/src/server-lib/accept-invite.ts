import { db } from '../adapters/index'
import { listAgreementsForTenant, recordAcceptance } from '../db/agreements'
import { tenantIdForSlug } from '../db/tenant-lookup'

/**
 * What an app's simulated accept-invitation route shares (`src/app/api/auth/accept-invite/route.ts` in the generated
 * app): reading the request and the clickwrap on join. The route itself stays the app's, as the guide says of every
 * simulated-only route: it opens with the simulated-mode 404, and calls the fake identity provider's `acceptInvite`
 * (`@sssb/kit/adapters/fake/auth`), the call the authorization scan's exemption for that path names. In real mode the
 * route never runs: the identity provider's own ticket sign-up accepts (`@sssb/kit/adapters/real/accept-invite-form`).
 */

/** The auth port's display-name limit, as the profile route holds it. */
const MAX_NAME_LENGTH = 256

/** The longest code read: far past a backup code and its separators. */
const MAX_CODE_LENGTH = 64

/**
 * What the accept page posts, checked: the invitation's id, the name (and locale) the new person starts with, and,
 * when the invited address is an account with a second factor, the code the page asked for (`kind` `authenticator`
 * unless it says `backup`).
 */
export interface AcceptInviteRequest {
    inviteId: string
    profile: { name: string; locale?: string }
    proof?: { code: string; kind?: 'authenticator' | 'backup' }
}

/**
 * The accept page's body as `acceptInvite` takes it, or null for a body to answer 400: an invitation id, and a name
 * that is a non-blank string of at most 256 characters (it is shown to every member of the team), and a locale, if
 * any, that is a string; a `code`, if any, a non-blank string of at most 64 characters, and a `kind`, if any,
 * `authenticator` or `backup`, only beside a code. Whether the invitation exists, whether the name is one a profile
 * may hold, and whether the code is taken, is `acceptInvite`'s to decide.
 */
export function acceptInviteRequest(body: Record<string, unknown>): AcceptInviteRequest | null {
    const { inviteId, name, locale, code, kind } = body
    if (typeof inviteId !== 'string' || typeof name !== 'string') return null
    if (name.trim() === '' || name.length > MAX_NAME_LENGTH) return null
    if (locale !== undefined && typeof locale !== 'string') return null
    if (code !== undefined && (typeof code !== 'string' || code.trim() === '' || code.length > MAX_CODE_LENGTH))
        return null
    if (kind !== undefined && (code === undefined || (kind !== 'authenticator' && kind !== 'backup'))) return null
    const profile = locale === undefined ? { name } : { name, locale }
    if (typeof code !== 'string') return { inviteId, profile }
    return { inviteId, profile, proof: kind === undefined ? { code } : { code, kind } }
}

/**
 * Clickwrap on join: accepting an invitation records the person's acceptance of their tenant's current agreements,
 * so whoever just joined is not stopped at once by an access gate they accepted by joining. A later version re-arms the
 * gate for them as for everyone. Not audited: accepting an invitation is outside the audit trail
 * (`@sssb/kit/db/audit`). In real mode a person who joins through the provider meets the gate's interstitial instead.
 */
export async function recordJoinAcceptances(joined: { id: string; tenantSlug: string }): Promise<void> {
    const tenantId = await tenantIdForSlug(db, joined.tenantSlug)
    if (!tenantId) return
    for (const agreement of await listAgreementsForTenant(db, tenantId)) {
        await recordAcceptance(db, {
            tenantId,
            agreementId: agreement.id,
            agreementVersion: agreement.version,
            userId: joined.id,
            metadata: { via: 'invite' },
        })
    }
}
