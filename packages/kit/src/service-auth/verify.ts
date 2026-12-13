import { decodeJwt, importSPKI, jwtVerify, type JWTVerifyOptions } from 'jose'
import { activeKeysForOrgSlug } from '../db/service-keys'
import type { DbPort } from '../ports/db'
import { AuthRequiredError } from '../ports/errors'
import { APP_SLUG } from '@sssb/app-config/identity'
import { presentedCredential } from './credential'

/**
 * The header a service caller sends its token in: `x-sssb-service-token: <jwt>`. Send this one, not `Authorization`,
 * through a deployment's public host: CloudFront replaces `Authorization` with its own signature on the way to the
 * server (./credential.ts), unless the deployment copies the token first (`SssbApp`'s `serviceTokenFromBearer`, for a
 * caller that cannot be changed). `Authorization: Bearer <jwt>` is still accepted when this is absent.
 */
export const SERVICE_TOKEN_HEADER = 'x-sssb-service-token'

/**
 * Audience every service JWT must carry — a token minted for one purpose can't be replayed at another. The one
 * exception is a key an operator named (`no_audience_reason`, {@link verifyServiceCaller}).
 */
export const SERVICE_JWT_AUDIENCE = `${APP_SLUG}-service`

/** What every token is held to, whatever its key. `iat` and `exp` are required, and checked. */
const EVERY_TOKEN = {
    algorithms: ['RS256'],
    requiredClaims: ['iat', 'exp'],
    clockTolerance: '30s',
} satisfies JWTVerifyOptions

/** How old a token that names this app may be. */
const MAX_TOKEN_AGE = '15m'

/**
 * How old a token with no audience may be: less, since its age is all that bounds its replay here by another service
 * it was sent to.
 */
const MAX_TOKEN_AGE_NO_AUDIENCE = '5m'

/** The verified caller behind an M2M request: which org (hence tenant) the signed token proves. */
export interface ServiceIdentity {
    kind: 'org-service'
    /** The `service_keys` row that verified this call — which key acted, recorded as its credential id. */
    keyId: string
    tenantId: string
    tenantSlug: string
    orgId: string
    orgSlug: string
    /**
     * Present when the token carried no audience, which its key is named for: a route that such a caller has no business
     * with can refuse it. Another service holding that counterparty's token can present it here until it ages out.
     */
    noAudience?: true
}

/**
 * Verifies an inbound service caller and resolves it to an org identity — the M2M analog of
 * auth.requireUser(). ONE code path in both fake and real modes on purpose: the fake token minter
 * signs real RS256 JWTs against keys stored in `service_keys`, so a demo/dev caller exercises the
 * EXACT production verification here — there is no fake shortcut to drift from.
 *
 * The unverified `iss` claim is read only to ROUTE to candidate public keys; nothing about the
 * caller is trusted until a key cryptographically verifies the signature (the winning key's row IS
 * the identity — the slug never grants it). Every failure — missing/malformed header, undecodable
 * token, no matching key, expired/wrong-audience/wrong-alg — collapses to the SAME opaque
 * AuthRequiredError, so a caller learns only "not authorized", never which check tripped.
 *
 * NO AUDIENCE (safeinsights/sssb#611). A token with no `aud` claim at all is tried against the keys an operator named
 * for it alone (`service_keys.no_audience_reason`), for a counterparty that cannot be changed, and may be at most
 * `MAX_TOKEN_AGE_NO_AUDIENCE` old; everything else it is held to alike. A token that has the claim, whatever it holds
 * (null and an empty list included), must name this app, on every key, the named ones included: what the exception
 * gives up is only what the token never said. The claim is looked for here, not left to the library, which checks
 * nothing about `aud` when it is given no audience to expect.
 */
export async function verifyServiceCaller(db: DbPort, request: Request): Promise<ServiceIdentity> {
    const token = presentedCredential(request, SERVICE_TOKEN_HEADER)
    if (!token) throw new AuthRequiredError()

    // Unverified decode for routing ONLY — read `iss` to pick candidate keys. Never trusted.
    let iss: string
    let noAudience: boolean
    try {
        const claims = decodeJwt(token)
        if (typeof claims.iss !== 'string' || claims.iss.length === 0) throw new Error('missing iss')
        iss = claims.iss
        noAudience = !Object.hasOwn(claims, 'aud')
    } catch {
        throw new AuthRequiredError()
    }

    const expected: JWTVerifyOptions = noAudience
        ? { ...EVERY_TOKEN, issuer: iss, maxTokenAge: MAX_TOKEN_AGE_NO_AUDIENCE }
        : { ...EVERY_TOKEN, issuer: iss, maxTokenAge: MAX_TOKEN_AGE, audience: SERVICE_JWT_AUDIENCE }
    const keys = await activeKeysForOrgSlug(db, iss)
    for (const key of keys) {
        if (noAudience && !key.acceptsNoAudience) continue
        try {
            await jwtVerify(token, await importSPKI(key.publicKeyPem, 'RS256'), expected)
            return {
                kind: 'org-service',
                keyId: key.keyId,
                tenantId: key.tenantId,
                tenantSlug: key.tenantSlug,
                orgId: key.orgId,
                orgSlug: key.orgSlug,
                ...(noAudience && { noAudience: true as const }),
            }
        } catch {
            // Signature/claims didn't check out against this candidate — try the next (rotation or a
            // cross-tenant slug collision). If none verify, fall through to the opaque failure below.
        }
    }
    throw new AuthRequiredError()
}
