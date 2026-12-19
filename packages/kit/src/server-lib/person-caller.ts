import type { AppPersonCredentialKind } from '@sssb/app-config/abilities'
import { auth, db } from '../adapters/index'
import { abilityActorFromCredential, abilityActorFromUser } from '../authz/authorize'
import type { AbilityActor } from '../core/abilities'
import { type OrgIdentity, orgIdentityForId, orgIdentityForSlug } from '../db/org-lookup'
import { tenantIdForSlug } from '../db/tenant-lookup'
import type { AuthUser } from '../ports/auth'
import { AuthRequiredError, NotFoundError } from '../ports/errors'
import { personalTokens } from './personal-tokens'

/**
 * A route whose caller is a PERSON who may come either with the browser session or with a credential of the app's own
 * in a header (a personal API token a command-line tool sends): {@link requirePersonCaller} resolves which, verifies
 * it, and returns the person's actor for `authorize(actor, action, subject)`. One handler serves both callers.
 *
 * ```ts
 * export async function POST(request: Request): Promise<Response> {
 *     return withPortErrors(request, async () => {
 *         const { actor, tenantId, org } = await requirePersonCaller(request, cliTokens)
 *         authorize(actor, 'create', { type: 'Item', orgId: org.id })
 *         // …
 *     })
 * }
 * ```
 *
 * The authorization scan (@sssb/kit/authz/route-scan.ts, "WHOSE ACTOR") takes what this returns for the caller, as it
 * takes `auth.requireUser()`'s, when it is THIS function, imported from this module and called directly with no spread
 * argument, and its verifier is a name imported from another module or a namespace import's member (a function written
 * in the route could return anyone).
 *
 * Which credential, in this order:
 *
 * - The verifier's header PRESENT (even empty): the token in it is verified, and nothing else is read. A token that
 *   does not verify, a credential bound to an org that is gone, or a person no longer a member of it is
 *   `AuthRequiredError` (a 401 through `withPortErrors`), never a fall back to the session: a caller that sent a
 *   token meant to be that token's person, and a stale CLI must learn its token is dead rather than act as whoever is
 *   signed in on the machine. When the request carries a session cookie too, the token wins and the session is not
 *   read.
 * - Otherwise the session (`auth.requireUser()`, `AuthRequiredError` when signed out), acting in its active org.
 *
 * Only the verifier's own header is read, never `Authorization`: behind SSSB's distribution that header is
 * CloudFront's signature of the origin request (`presentedCredential`'s comment, ../service-auth/credential.ts), and in
 * front of it a `Bearer` there may be the auth provider's own session token. The header's name is `x-` and lowercase
 * letters, digits and hyphens: a header no browser sends of its own, and one a page on another origin cannot set
 * without a CORS preflight, which fails unless the route answers it with `Access-Control-Allow-Origin` and credentials.
 *
 * The cross-site guard is the route's, as for every mutation: call this inside `withPortErrors(request, …)`, which
 * runs `refuseCrossSite` first, for both callers. A session caller needs it (the cookie is sent by the browser on its
 * own); a token caller passes it by sending what a CLI sends anyway, no `Sec-Fetch-Site` and a JSON body on a POST,
 * PUT or PATCH. So a token caller cannot post a form or a file's bytes to such a route: an upload goes through a
 * storage upload target, as a browser's does.
 *
 * The person's standing is read on every call, for both: a token caller's through `abilityActorFromCredential`
 * (removed or demoted, they are judged as they are now), a session's through the session. A token caller's actor
 * never wields `manageAll`, and reaches a session-only subject only where the app's `nonSessionAdministration` widens
 * it to the token's kind (@sssb/kit/core/abilities). SSSB's configured auth port also holds the person's account to
 * the tenant of the token's org (`getMember`, safeinsights/sssb#987): a person whose account names another tenant now
 * has no standing in this one's orgs. A token issued before the person's current membership of its org began (one
 * removed and added again since, where the port says when: `issuedAt`, safeinsights/sssb#1009) is refused too.
 *
 * SSSB's own personal API tokens plug in here as a verifier of their own, `personalTokens`
 * (`@sssb/kit/server-lib/personal-tokens`, safeinsights/sssb#108): `requirePersonCaller(request, personalTokens)`. An
 * app with a token of its own passes its own verifier, as before.
 *
 * A refusal is the same 401 whatever the reason. SSSB's verifier also records a token it refuses against its own row
 * (revoked, expired, or, from `standingLost`, its owner no longer a member of its team) on that team's audit trail as
 * `sign-in.failed`, at most once per token in 15 minutes, holding the refusal at most a second for it
 * (./failed-sign-ins.ts). An app's verifier records nothing of the kind.
 */

/** What a verifier proves of a token: whose it is, and the org and tenant the token is bound to. */
export interface VerifiedPersonCredential {
    /** The person's id at the auth provider, the `AuthUser.id` their session would carry. */
    userId: string
    /** The tenant the credential belongs to (a `tenants` row's id). */
    tenantId: string
    /** The org the credential is bound to (an `organizations` row's id, in that tenant): where the actor acts. */
    orgId: string
    /**
     * Which credential: one of the app's person credential kinds (`AppPersonCredentialKind`, `@sssb/app-config/abilities`),
     * or `api-token` from SSSB's own verifier (`personalTokens`, ./personal-tokens.ts) alone, and its id (the token
     * row's id, never the secret), recorded on the actor and in the audit trail.
     */
    credential: { kind: AppPersonCredentialKind | 'api-token'; id: string }
    /**
     * Optional: when the credential was issued (an ISO time). A credential issued before the person's current
     * membership of the org began (`MemberStanding.memberSince`) is refused as if they were no member: it was issued to
     * an earlier membership (safeinsights/sssb#1009).
     */
    issuedAt?: string
}

/** The app's verifier for one kind of person credential sent in a header of its own. */
export interface PersonCredentialVerifier {
    /** The header the credential arrives in: `x-`, then lowercase letters, digits and hyphens (`x-acme-token`). */
    readonly header: string
    /**
     * The person the token belongs to, or null when it does not verify (unknown, expired, revoked, malformed). Compare
     * a hash of the token in constant time; never log it.
     */
    verify(token: string): Promise<VerifiedPersonCredential | null>
    /**
     * Optional: told when a token verified but its person is no longer a member of the org it is bound to, or the
     * token was issued before their current membership began (`issuedAt`), just before the caller is refused (401). A
     * verifier over a store revokes the token here, so its owner's list says why it stopped. What it throws is
     * swallowed: the refusal stands either way.
     */
    standingLost?(credential: VerifiedPersonCredential): Promise<void>
}

/** The caller {@link requirePersonCaller} resolved. */
export interface PersonCaller {
    /** The person, with the credential they came with: `session`, or the verifier's kind. Hand it to `authorize`. */
    actor: AbilityActor
    /** The tenant the actor acts in, for `db.withTenant`. */
    tenantId: string
    /** The org the actor acts in: the session's active org, or the one the token is bound to. */
    org: OrgIdentity
    /** The session's user, or null for a caller that came with a token (there is no session to read). */
    user: AuthUser | null
}

const HEADER = /^x-[a-z0-9][a-z0-9-]*$/
const KIND = /^[a-z][a-z0-9-]*$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/**
 * Kinds a verifier may not claim: a session's actor is built from the session, an email is SSSB's intake's, and an
 * `api-token` is SSSB's own verifier's (checked by identity below), so an app's verifier cannot pass its tokens off as
 * SSSB's in the audit trail.
 */
const RESERVED_KINDS: readonly string[] = ['session', 'inbound-email', 'api-token']

/**
 * The person calling this route, by the credential in `verifier.header` when the request carries that header, else by
 * the session (see the module's header).
 *
 * @throws AuthRequiredError (a 401) when the token does not verify or is dead, or, with no token, when signed out.
 * @throws NotFoundError (a 404) when the session's tenant or active org has no row.
 * @throws Error (a programming error, a 500) on a malformed header name, or a verifier result with a reserved or
 *   malformed kind, an empty user or credential id, or a tenant or org id that is not a uuid.
 */
export async function requirePersonCaller(request: Request, verifier: PersonCredentialVerifier): Promise<PersonCaller> {
    if (!HEADER.test(verifier.header)) {
        throw new Error(
            `requirePersonCaller: the header must be x- and lowercase letters, digits and hyphens, got "${verifier.header}"`,
        )
    }
    const token = request.headers.get(verifier.header)
    return token === null ? sessionCaller() : tokenCaller(token.trim(), verifier)
}

async function sessionCaller(): Promise<PersonCaller> {
    const user = await auth.requireUser()
    const tenantId = await tenantIdForSlug(db, user.tenantSlug)
    if (!tenantId) throw new NotFoundError('unknown tenant')
    const org = await orgIdentityForSlug(db, tenantId, user.orgSlug)
    if (!org) throw new NotFoundError('unknown org')
    return { actor: abilityActorFromUser(user, org.id), tenantId, org, user }
}

async function tokenCaller(token: string, verifier: PersonCredentialVerifier): Promise<PersonCaller> {
    if (token === '') throw new AuthRequiredError()
    const verified = await verifier.verify(token)
    if (!verified) throw new AuthRequiredError()
    const { userId, tenantId, orgId, credential } = verified
    const kind: string = credential.kind
    if (!KIND.test(kind) || (RESERVED_KINDS.includes(kind) && !(kind === 'api-token' && verifier === personalTokens))) {
        throw new Error(`requirePersonCaller: the verifier returned a credential kind it may not claim: "${kind}"`)
    }
    if (userId.length === 0 || credential.id.length === 0) {
        throw new Error('requirePersonCaller: the verifier returned an empty user or credential id')
    }
    if (!UUID.test(tenantId) || !UUID.test(orgId)) {
        throw new Error('requirePersonCaller: the verifier returned a tenant or org id that is not a uuid')
    }
    // The org is read from one row, within the credential's tenant: a token bound to an org that is gone is dead.
    const org = await orgIdentityForId(db, tenantId, orgId)
    if (!org) throw new AuthRequiredError()
    const actor = await abilityActorFromCredential(auth, {
        userId,
        org,
        credential,
        ...(verified.issuedAt === undefined ? {} : { issuedAt: verified.issuedAt }),
    })
    if (!actor) {
        // No longer a member of the token's org: the verifier may revoke it. Its failure changes nothing here.
        try {
            await verifier.standingLost?.(verified)
        } catch {
            // Thrown or rejected alike.
        }
        throw new AuthRequiredError()
    }
    return { actor, tenantId, org, user: null }
}
