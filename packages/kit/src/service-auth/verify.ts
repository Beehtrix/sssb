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

/** The longest `iss` a token may name: longer than any team's slug, so never one. */
const MAX_ISS_LENGTH = 255

/** A C0 control character or DEL, which no team's slug holds. */
// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/

/**
 * Audience every service JWT must carry — a token minted for one purpose can't be replayed at another. The one
 * exception is a key an operator named (`no_audience_reason`), on a route that admits it ({@link verifyServiceCaller}).
 */
export const SERVICE_JWT_AUDIENCE = `${APP_SLUG}-service`

/** What every token is held to, whatever its key. `iat` and `exp` are required, and checked. */
const EVERY_TOKEN = {
    algorithms: ['RS256'],
    requiredClaims: ['iat', 'exp'],
    clockTolerance: '30s',
} satisfies JWTVerifyOptions

/** How old a token that names this app may be, in seconds. */
const MAX_TOKEN_AGE = 15 * 60

/**
 * How old a token with no audience may be, in seconds: less, since its age is all that bounds its replay here by another
 * service it was sent to.
 */
const MAX_TOKEN_AGE_NO_AUDIENCE = 5 * 60

/** What a route asks of its service caller beyond what SSSB holds every token to ({@link verifyServiceCaller}). */
export interface ServiceCallerOptions {
    /**
     * Admit a token with no audience, from a key an operator named for it (`service_keys.no_audience_reason`). Without
     * it such a token is refused here like any other failure, so it takes both the operator's reason on the key and
     * the route's word: a named key reaches only the routes that pass this. A token that has an audience is unaffected.
     */
    allowNoAudience?: boolean | undefined
    /**
     * How old, in seconds, a token may be on this route, by its `iat`, with the same half-minute allowance for a clock
     * out of step as SSSB's own limit. It can only lower SSSB's limit (15 minutes, or 5 for a token with no audience):
     * the smaller applies, so a larger value changes nothing. A value that is not a finite number above zero throws.
     */
    maxTokenAge?: number | undefined
}

/**
 * The options checked before anything else: a mistake in them is the route's, and throws (a 500), never a 401 that
 * reads as the caller's. `Math.min` with `NaN` is `NaN`, which is no limit; the JWT library refuses it today (inside
 * the loop's `catch`, so every caller would get a 401), and nothing here should rest on that. Each is read once, and only
 * as the object's own property: one inherited from a polluted `Object.prototype` is not the route's.
 */
function checkOptions(options: ServiceCallerOptions): { allowNoAudience: boolean; maxTokenAge: number } {
    const allowNoAudience: unknown = Object.hasOwn(options, 'allowNoAudience') ? options.allowNoAudience : undefined
    const maxTokenAge: unknown = Object.hasOwn(options, 'maxTokenAge') ? options.maxTokenAge : undefined
    if (allowNoAudience !== undefined && typeof allowNoAudience !== 'boolean') {
        throw new TypeError('verifyServiceCaller: allowNoAudience must be true or false')
    }
    const admits = allowNoAudience === true
    if (maxTokenAge === undefined) return { allowNoAudience: admits, maxTokenAge: Number.POSITIVE_INFINITY }
    if (typeof maxTokenAge !== 'number' || !Number.isFinite(maxTokenAge) || maxTokenAge <= 0) {
        throw new TypeError('verifyServiceCaller: maxTokenAge must be a finite number of seconds above zero')
    }
    return { allowNoAudience: admits, maxTokenAge }
}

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
     * Present when the token carried no audience, which its key is named for and the route admitted
     * (`allowNoAudience`). Another service holding that counterparty's token can present it here until it ages out.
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
 * nothing about `aud` when it is given no audience to expect. Such a token is admitted only on a route that passes
 * `allowNoAudience: true` (safeinsights/sssb#735): everywhere else it is refused as a key that is not named would be,
 * by the same path, so the 401 does not say which of the two refused it.
 *
 * A route may hold its callers' tokens to a shorter age with `maxTokenAge` (safeinsights/sssb#736), never a longer one.
 */
export async function verifyServiceCaller(
    db: DbPort,
    request: Request,
    options: ServiceCallerOptions = {},
): Promise<ServiceIdentity> {
    const route = checkOptions(options)
    const token = presentedCredential(request, SERVICE_TOKEN_HEADER)
    if (!token) throw new AuthRequiredError()

    // Unverified decode for routing ONLY — read `iss` to pick candidate keys. Never trusted.
    let iss: string
    let noAudience: boolean
    try {
        const claims = decodeJwt(token)
        if (typeof claims.iss !== 'string' || claims.iss.length === 0) throw new Error('missing iss')
        // An `iss` that can be no team's slug is refused here, as any bad token is: a control character (a NUL, which
        // Postgres refuses as a query parameter, would answer a 500) or a length no slug has.
        if (claims.iss.length > MAX_ISS_LENGTH || CONTROL_CHARACTER.test(claims.iss)) throw new Error('not a slug')
        iss = claims.iss
        noAudience = !Object.hasOwn(claims, 'aud')
    } catch {
        throw new AuthRequiredError()
    }

    const expected: JWTVerifyOptions = noAudience
        ? { ...EVERY_TOKEN, issuer: iss, maxTokenAge: Math.min(MAX_TOKEN_AGE_NO_AUDIENCE, route.maxTokenAge) }
        : {
              ...EVERY_TOKEN,
              issuer: iss,
              maxTokenAge: Math.min(MAX_TOKEN_AGE, route.maxTokenAge),
              audience: SERVICE_JWT_AUDIENCE,
          }
    const keys = await activeKeysForOrgSlug(db, iss)
    for (const key of keys) {
        // Both are needed: the operator's reason on the key, and the route's word.
        if (noAudience && !(key.acceptsNoAudience && route.allowNoAudience)) continue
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
