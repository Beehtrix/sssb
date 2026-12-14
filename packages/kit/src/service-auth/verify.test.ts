import { exportSPKI, generateKeyPair, SignJWT } from 'jose'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { makeTestTmpDir } from '../testing/tmp-dir'
import { fakeDb } from '../adapters/fake/db'
import type { DbPort } from '../ports/db'
import { AuthRequiredError } from '../ports/errors'
import { SERVICE_JWT_AUDIENCE, type ServiceCallerOptions, verifyServiceCaller } from './verify'

// Real RS256 crypto against real pglite rows in a throwaway data dir — verify.ts imports no vendor
// adapters, so nothing here trips `server-only` and the whole verification path runs for real.
const tmp = makeTestTmpDir('app-svc-verify-')

interface OrgRef {
    tenantId: string
    tenantSlug: string
    orgId: string
    orgSlug: string
}

async function makeOrg(slug: string): Promise<OrgRef> {
    const db = fakeDb.getDb()
    const tenant = await db
        .selectFrom('tenants')
        .select(['id', 'slug'])
        .where('slug', '=', 'harbor')
        .executeTakeFirstOrThrow()
    const org = await db
        .insertInto('organizations')
        .values({ tenant_id: tenant.id, slug, name: slug })
        .returning('id')
        .executeTakeFirstOrThrow()
    return { tenantId: tenant.id, tenantSlug: tenant.slug, orgId: org.id, orgSlug: slug }
}

/** Insert a key row and return its id — the id an identity names as the key that verified it. */
async function insertKey(org: OrgRef, publicKeyPem: string, revoked = false): Promise<string> {
    const row = await fakeDb
        .getDb()
        .insertInto('service_keys')
        .values({
            tenant_id: org.tenantId,
            org_id: org.orgId,
            public_key_pem: publicKeyPem,
            revoked_at: revoked ? new Date().toISOString() : null,
        })
        .returning('id')
        .executeTakeFirstOrThrow()
    return row.id
}

async function genKeypair() {
    const { privateKey, publicKey } = await generateKeyPair('RS256', { extractable: true })
    return { privateKey, publicKeyPem: await exportSPKI(publicKey) }
}

function req(token: string): Request {
    return new Request('http://localhost/api/service/jobs', { headers: { authorization: `Bearer ${token}` } })
}

const expectReject = (token: string) =>
    expect(verifyServiceCaller(fakeDb, req(token))).rejects.toBeInstanceOf(AuthRequiredError)

interface Fixture {
    orgValid: OrgRef
    orgRotate: OrgRef
    validToken: string
    expiredToken: string
    iatOldToken: string
    wrongAudToken: string
    missingExpToken: string
    missingIatToken: string
    hs256Token: string
    foreignSigToken: string
    unknownOrgToken: string
    revokedKeyToken: string
    rotationToken: string
    validKeyId: string
    rotationOldKeyId: string
    rotationNewKeyId: string
}

let fx: Fixture

beforeAll(async () => {
    process.env['APP_DATA_DIR'] = tmp
    await fakeDb.ready()

    const now = Math.floor(Date.now() / 1000)

    const orgValid = await makeOrg('svc-valid')
    const kpValid = await genKeypair()
    const validKeyId = await insertKey(orgValid, kpValid.publicKeyPem)

    const validToken = await new SignJWT({})
        .setProtectedHeader({ alg: 'RS256' })
        .setIssuer(orgValid.orgSlug)
        .setAudience(SERVICE_JWT_AUDIENCE)
        .setIssuedAt()
        .setExpirationTime('15m')
        .sign(kpValid.privateKey)

    const expiredToken = await new SignJWT({})
        .setProtectedHeader({ alg: 'RS256' })
        .setIssuer(orgValid.orgSlug)
        .setAudience(SERVICE_JWT_AUDIENCE)
        .setIssuedAt(now - 120)
        .setExpirationTime(now - 60)
        .sign(kpValid.privateKey)

    const iatOldToken = await new SignJWT({})
        .setProtectedHeader({ alg: 'RS256' })
        .setIssuer(orgValid.orgSlug)
        .setAudience(SERVICE_JWT_AUDIENCE)
        .setIssuedAt(now - 16 * 60)
        .setExpirationTime(now + 5 * 60)
        .sign(kpValid.privateKey)

    const wrongAudToken = await new SignJWT({})
        .setProtectedHeader({ alg: 'RS256' })
        .setIssuer(orgValid.orgSlug)
        .setAudience('some-other-audience')
        .setIssuedAt()
        .setExpirationTime('15m')
        .sign(kpValid.privateKey)

    const missingExpToken = await new SignJWT({})
        .setProtectedHeader({ alg: 'RS256' })
        .setIssuer(orgValid.orgSlug)
        .setAudience(SERVICE_JWT_AUDIENCE)
        .setIssuedAt()
        .sign(kpValid.privateKey)

    const missingIatToken = await new SignJWT({})
        .setProtectedHeader({ alg: 'RS256' })
        .setIssuer(orgValid.orgSlug)
        .setAudience(SERVICE_JWT_AUDIENCE)
        .setExpirationTime('15m')
        .sign(kpValid.privateKey)

    // HS256 signed with the PEM text as the shared secret — the classic alg-confusion attempt. The
    // algorithms allowlist (RS256 only) must reject it outright.
    const hs256Token = await new SignJWT({})
        .setProtectedHeader({ alg: 'HS256' })
        .setIssuer(orgValid.orgSlug)
        .setAudience(SERVICE_JWT_AUDIENCE)
        .setIssuedAt()
        .setExpirationTime('15m')
        .sign(new TextEncoder().encode(kpValid.publicKeyPem))

    // A real org whose stored key does NOT match the signer of this token.
    const orgForeign = await makeOrg('svc-foreign')
    await insertKey(orgForeign, (await genKeypair()).publicKeyPem)
    const kpOther = await genKeypair()
    const foreignSigToken = await new SignJWT({})
        .setProtectedHeader({ alg: 'RS256' })
        .setIssuer(orgForeign.orgSlug)
        .setAudience(SERVICE_JWT_AUDIENCE)
        .setIssuedAt()
        .setExpirationTime('15m')
        .sign(kpOther.privateKey)

    // iss points at an org that has no rows at all.
    const kpGhost = await genKeypair()
    const unknownOrgToken = await new SignJWT({})
        .setProtectedHeader({ alg: 'RS256' })
        .setIssuer('svc-does-not-exist')
        .setAudience(SERVICE_JWT_AUDIENCE)
        .setIssuedAt()
        .setExpirationTime('15m')
        .sign(kpGhost.privateKey)

    // A key that exists but is revoked — a token validly signed by it must still be rejected.
    const orgRevoked = await makeOrg('svc-revoked')
    const kpRevoked = await genKeypair()
    await insertKey(orgRevoked, kpRevoked.publicKeyPem, true)
    const revokedKeyToken = await new SignJWT({})
        .setProtectedHeader({ alg: 'RS256' })
        .setIssuer(orgRevoked.orgSlug)
        .setAudience(SERVICE_JWT_AUDIENCE)
        .setIssuedAt()
        .setExpirationTime('15m')
        .sign(kpRevoked.privateKey)

    // Rotation: two active keys, token signed by the NEWER one — the loop must find it among candidates.
    const orgRotate = await makeOrg('svc-rotate')
    const kpOld = await genKeypair()
    const kpNew = await genKeypair()
    const rotationOldKeyId = await insertKey(orgRotate, kpOld.publicKeyPem)
    const rotationNewKeyId = await insertKey(orgRotate, kpNew.publicKeyPem)
    const rotationToken = await new SignJWT({})
        .setProtectedHeader({ alg: 'RS256' })
        .setIssuer(orgRotate.orgSlug)
        .setAudience(SERVICE_JWT_AUDIENCE)
        .setIssuedAt()
        .setExpirationTime('15m')
        .sign(kpNew.privateKey)

    fx = {
        orgValid,
        orgRotate,
        validToken,
        expiredToken,
        iatOldToken,
        wrongAudToken,
        missingExpToken,
        missingIatToken,
        hs256Token,
        foreignSigToken,
        unknownOrgToken,
        revokedKeyToken,
        rotationToken,
        validKeyId,
        rotationOldKeyId,
        rotationNewKeyId,
    }
}, 30_000)

afterAll(() => {
    delete process.env['APP_DATA_DIR']
})

describe('verifyServiceCaller', () => {
    test('a valid token resolves to the org identity with all ids', async () => {
        const identity = await verifyServiceCaller(fakeDb, req(fx.validToken))
        expect(identity).toEqual({
            kind: 'org-service',
            keyId: fx.validKeyId,
            tenantId: fx.orgValid.tenantId,
            tenantSlug: 'harbor',
            orgId: fx.orgValid.orgId,
            orgSlug: 'svc-valid',
        })
    })

    test('a rotation second active key still verifies', async () => {
        const identity = await verifyServiceCaller(fakeDb, req(fx.rotationToken))
        expect(identity.orgSlug).toBe('svc-rotate')
        // ...and names the key that actually verified it, not merely one of the org's keys.
        expect(identity.keyId).toBe(fx.rotationNewKeyId)
        expect(identity.keyId).not.toBe(fx.rotationOldKeyId)
        expect(identity.orgId).toBe(fx.orgRotate.orgId)
        expect(identity.tenantId).toBe(fx.orgRotate.tenantId)
    })

    test('an expired token is rejected', () => expectReject(fx.expiredToken))
    test('an iat older than 15m is rejected', () => expectReject(fx.iatOldToken))
    test('a wrong audience is rejected', () => expectReject(fx.wrongAudToken))
    test('a token missing exp is rejected', () => expectReject(fx.missingExpToken))
    test('a token missing iat is rejected', () => expectReject(fx.missingIatToken))
    test('an HS256 token is rejected', () => expectReject(fx.hs256Token))
    test("another key's signature for the org is rejected", () => expectReject(fx.foreignSigToken))
    test('an unknown org is rejected', () => expectReject(fx.unknownOrgToken))
    test('a revoked key is rejected', () => expectReject(fx.revokedKeyToken))

    // Behind a deployment's CloudFront, `Authorization` reaches the server as CloudFront's own SigV4 signature: the token
    // must arrive in its own header, which wins over whatever `Authorization` holds.
    test('the token in x-sssb-service-token verifies, beside a SigV4 Authorization header', async () => {
        const { SERVICE_TOKEN_HEADER } = await import('./verify')
        const signed = 'AWS4-HMAC-SHA256 Credential=AKIA/20261119/us-east-1/lambda/aws4_request, Signature=abc'
        const viaHost = new Request('http://localhost/api/service/jobs', {
            headers: { [SERVICE_TOKEN_HEADER]: fx.validToken, authorization: signed },
        })
        expect((await verifyServiceCaller(fakeDb, viaHost)).orgSlug).toBe('svc-valid')
        // The header wins: a valid Bearer beside a bad header is still refused.
        const both = new Request('http://localhost/api/service/jobs', {
            headers: { [SERVICE_TOKEN_HEADER]: 'not-a-jwt', authorization: `Bearer ${fx.validToken}` },
        })
        await expect(verifyServiceCaller(fakeDb, both)).rejects.toBeInstanceOf(AuthRequiredError)
    })

    test('malformed / missing headers throw AuthRequiredError, never a crash', async () => {
        await expectReject('not-a-jwt')
        await expectReject('a.b.c')
        await expect(verifyServiceCaller(fakeDb, new Request('http://localhost/x'))).rejects.toBeInstanceOf(
            AuthRequiredError,
        )
        await expect(
            verifyServiceCaller(fakeDb, new Request('http://localhost/x', { headers: { authorization: 'Basic zzz' } })),
        ).rejects.toBeInstanceOf(AuthRequiredError)
    })
})

/**
 * A key an operator named for a counterparty that sends no audience (`no_audience_reason`, safeinsights/sssb#611): its
 * tokens may leave `aud` out and nothing else, and no other key's may.
 */
describe('a token with no audience', () => {
    type Claims = Record<string, unknown>
    interface Caller {
        org: OrgRef
        keyId: string
        sign(claims?: Claims): Promise<string>
    }

    /** An org with one key of its own, named as one that may send no audience when `reason` is given. */
    async function caller(slug: string, reason: string | null, org?: OrgRef): Promise<Caller> {
        const kp = await genKeypair()
        const ref = org ?? (await makeOrg(slug))
        const row = await fakeDb
            .getDb()
            .insertInto('service_keys')
            .values({
                tenant_id: ref.tenantId,
                org_id: ref.orgId,
                public_key_pem: kp.publicKeyPem,
                revoked_at: null,
                no_audience_reason: reason,
            })
            .returning('id')
            .executeTakeFirstOrThrow()
        return {
            org: ref,
            keyId: row.id,
            sign: async (claims = {}) => {
                const now = Math.floor(Date.now() / 1000)
                const payload: Claims = { iss: ref.orgSlug, iat: now, exp: now + 60, ...claims }
                for (const [name, value] of Object.entries(payload)) if (value === undefined) delete payload[name]
                return new SignJWT(payload).setProtectedHeader({ alg: 'RS256' }).sign(kp.privateKey)
            },
        }
    }
    /** On a route that admits a token with no audience, unless `options` says otherwise. */
    const ADMITS: ServiceCallerOptions = { allowNoAudience: true }
    const verify = (token: string, options = ADMITS) => verifyServiceCaller(fakeDb, req(token), options)
    const refuse = (token: string, options = ADMITS) =>
        expect(verifyServiceCaller(fakeDb, req(token), options)).rejects.toBeInstanceOf(AuthRequiredError)
    const now = () => Math.floor(Date.now() / 1000)

    test('verifies on the key named for it, and the identity says so', async () => {
        const legacy = await caller('svc-legacy', 'Wharf Systems, which cannot be changed')
        expect(await verify(await legacy.sign())).toEqual({
            kind: 'org-service',
            keyId: legacy.keyId,
            tenantId: legacy.org.tenantId,
            tenantSlug: 'harbor',
            orgId: legacy.org.orgId,
            orgSlug: 'svc-legacy',
            noAudience: true,
        })
    })

    test('is refused on its own key by a route that does not admit it, the same 401 as a key not named', async () => {
        const legacy = await caller('svc-legacy-route', 'the old caller')
        const token = await legacy.sign()
        for (const options of [undefined, {}, { allowNoAudience: false }, { maxTokenAge: 60 }]) {
            await expect(verifyServiceCaller(fakeDb, req(token), options)).rejects.toBeInstanceOf(AuthRequiredError)
        }
        expect((await verify(token)).keyId).toBe(legacy.keyId)
        // The refusal is the one a key that is not named gets: same error, same message.
        const plain = await caller('svc-plain-route', null)
        const caught = (error: unknown) => error
        const byRoute = await verifyServiceCaller(fakeDb, req(token)).catch(caught)
        const byKey = await verify(await plain.sign()).catch(caught)
        expect(byRoute).toBeInstanceOf(AuthRequiredError)
        expect(byRoute).toEqual(byKey)
    })

    test('a token that names this app is unaffected by the option, on a named key or not', async () => {
        const legacy = await caller('svc-legacy-unaffected', 'the old caller')
        const plain = await caller('svc-plain-unaffected', null)
        for (const who of [legacy, plain]) {
            const token = await who.sign({ aud: SERVICE_JWT_AUDIENCE })
            for (const allowNoAudience of [undefined, false, true]) {
                const identity = await verify(token, { allowNoAudience })
                expect(identity.keyId).toBe(who.keyId)
                expect(identity).not.toHaveProperty('noAudience')
            }
            // A wrong one is refused whatever the route says.
            await refuse(await who.sign({ aud: 'another-service' }))
        }
    })

    test('is refused on every other key, another key of the same org included', async () => {
        const plain = await caller('svc-plain', null)
        await refuse(await plain.sign())
        // Beside a named key: the exception is the key's, never the org's.
        const named = await caller('svc-mixed', 'the old caller')
        const beside = await caller('svc-mixed', null, named.org)
        await refuse(await beside.sign())
        expect((await verify(await named.sign())).keyId).toBe(named.keyId)
        expect((await verify(await beside.sign({ aud: SERVICE_JWT_AUDIENCE }))).keyId).toBe(beside.keyId)
    })

    test('a claim that is there must name this app, on the named key too, whatever it holds', async () => {
        const legacy = await caller('svc-legacy-aud', 'the old caller')
        for (const aud of ['another-service', null, '', [], ['another-service'], 0, false, {}]) {
            await refuse(await legacy.sign({ aud }))
        }
        for (const aud of [SERVICE_JWT_AUDIENCE, [SERVICE_JWT_AUDIENCE, 'another-service']]) {
            const identity = await verify(await legacy.sign({ aud }))
            expect(identity.keyId).toBe(legacy.keyId)
            // It named this app, so it is a caller like any other.
            expect(identity).not.toHaveProperty('noAudience')
        }
    })

    test('may be five minutes old, where one that names this app may be fifteen', async () => {
        const legacy = await caller('svc-legacy-age', 'the old caller')
        const aged = (seconds: number, claims: Claims = {}) =>
            legacy.sign({ iat: now() - seconds, exp: now() + 600, ...claims })
        expect((await verify(await aged(4 * 60))).keyId).toBe(legacy.keyId)
        await refuse(await aged(6 * 60))
        expect((await verify(await aged(14 * 60, { aud: SERVICE_JWT_AUDIENCE }))).keyId).toBe(legacy.keyId)
        // Nor made younger by a time still to come.
        await refuse(await aged(-10 * 60))
    })

    test('is held to everything else alike', async () => {
        const legacy = await caller('svc-legacy-rest', 'the old caller')
        const other = await caller('svc-legacy-other', 'another old caller')
        await refuse(await legacy.sign({ exp: now() - 60 }))
        await refuse(await legacy.sign({ exp: undefined }))
        await refuse(await legacy.sign({ iat: undefined }))
        await refuse(await legacy.sign({ iss: undefined }))
        // Signed with its own key, in another org's name.
        await refuse(await legacy.sign({ iss: other.org.orgSlug }))
        await fakeDb
            .getDb()
            .updateTable('service_keys')
            .set({ revoked_at: new Date().toISOString() })
            .where('id', '=', legacy.keyId)
            .execute()
        await refuse(await legacy.sign())
    })

    test('a clock half a minute out still passes, with an audience or without', async () => {
        const legacy = await caller('svc-legacy-clock', 'the old caller')
        for (const aud of [undefined, SERVICE_JWT_AUDIENCE]) {
            // Ahead of ours, and behind it with a token that has just run out.
            for (const claims of [
                { iat: now() + 20, exp: now() + 80 },
                { iat: now() - 80, exp: now() - 20 },
            ]) {
                expect((await verify(await legacy.sign({ ...claims, aud }))).keyId).toBe(legacy.keyId)
            }
        }
    })

    test('two tenants whose teams share a slug and a key: only the row that is named lets a token leave it out', async () => {
        const kp = await genKeypair()
        const named = await makeOrg('svc-shared')
        const db = fakeDb.getDb()
        const lakeside = await db
            .selectFrom('tenants')
            .select('id')
            .where('slug', '=', 'lakeside')
            .executeTakeFirstOrThrow()
        const plain = await db
            .insertInto('organizations')
            .values({ tenant_id: lakeside.id, slug: 'svc-shared', name: 'svc-shared' })
            .returning('id')
            .executeTakeFirstOrThrow()
        await db
            .insertInto('service_keys')
            .values([
                { tenant_id: lakeside.id, org_id: plain.id, public_key_pem: kp.publicKeyPem },
                {
                    tenant_id: named.tenantId,
                    org_id: named.orgId,
                    public_key_pem: kp.publicKeyPem,
                    no_audience_reason: 'the old caller',
                },
            ])
            .execute()
        const token = await new SignJWT({ iss: 'svc-shared', iat: now(), exp: now() + 60 })
            .setProtectedHeader({ alg: 'RS256' })
            .sign(kp.privateKey)
        expect(await verify(token)).toMatchObject({ orgId: named.orgId, noAudience: true })
    })

    test('a row that came back without the column is no exception', async () => {
        const legacy = await caller('svc-legacy-column', 'the old caller')
        const keys = await fakeDb
            .getDb()
            .selectFrom('service_keys')
            .select('public_key_pem')
            .where('id', '=', legacy.keyId)
            .executeTakeFirstOrThrow()
        // A stand-in database, as a test double writes one: every row, less the column its author did not know of.
        const query: object = new Proxy(
            {},
            {
                get: (_, name) =>
                    name === 'execute'
                        ? async () => [
                              {
                                  key_id: legacy.keyId,
                                  public_key_pem: keys.public_key_pem,
                                  tenant_id: 't',
                                  tenant_slug: 't',
                                  org_id: 'o',
                                  org_slug: legacy.org.orgSlug,
                              },
                          ]
                        : () => query,
            },
        )
        const standIn = { ready: async () => {}, getDb: () => query } as unknown as DbPort
        await expect(verifyServiceCaller(standIn, req(await legacy.sign()), ADMITS)).rejects.toBeInstanceOf(
            AuthRequiredError,
        )
        const ordinary = await legacy.sign({ aud: SERVICE_JWT_AUDIENCE })
        expect((await verifyServiceCaller(standIn, req(ordinary))).keyId).toBe(legacy.keyId)
    })

    test('the exception always says something: the database refuses a blank reason', async () => {
        for (const reason of ['', '   ', '\n\t', 'x'.repeat(501)]) {
            await expect(caller(`svc-blank-${reason.length}`, reason)).rejects.toThrow('no_audience_reason')
        }
    })
})

test("an option inherited from a polluted Object.prototype is not the route's", async () => {
    const kp = await genKeypair()
    const org = await makeOrg('svc-polluted')
    await fakeDb
        .getDb()
        .insertInto('service_keys')
        .values({
            tenant_id: org.tenantId,
            org_id: org.orgId,
            public_key_pem: kp.publicKeyPem,
            no_audience_reason: 'the old caller',
        })
        .execute()
    const now = Math.floor(Date.now() / 1000)
    const token = await new SignJWT({ iss: org.orgSlug, iat: now, exp: now + 60 })
        .setProtectedHeader({ alg: 'RS256' })
        .sign(kp.privateKey)
    const prototype = Object.prototype as Record<string, unknown>
    prototype['allowNoAudience'] = true
    try {
        for (const options of [undefined, {}]) {
            await expect(verifyServiceCaller(fakeDb, req(token), options)).rejects.toBeInstanceOf(AuthRequiredError)
        }
    } finally {
        delete prototype['allowNoAudience']
    }
    expect((await verifyServiceCaller(fakeDb, req(token), { allowNoAudience: true })).orgId).toBe(org.orgId)
})

/**
 * A route's own age limit (`maxTokenAge`, safeinsights/sssb#736): it can lower SSSB's, never raise it, and a value that
 * cannot be a limit is the route's mistake, thrown at the call.
 */
describe("a route's maxTokenAge", () => {
    const now = () => Math.floor(Date.now() / 1000)
    let sign: (seconds: number, aud?: string) => Promise<string>
    let keyId: string

    beforeAll(async () => {
        const org = await makeOrg('svc-age')
        const kp = await genKeypair()
        const row = await fakeDb
            .getDb()
            .insertInto('service_keys')
            .values({
                tenant_id: org.tenantId,
                org_id: org.orgId,
                public_key_pem: kp.publicKeyPem,
                no_audience_reason: 'the old caller',
            })
            .returning('id')
            .executeTakeFirstOrThrow()
        keyId = row.id
        // Issued `seconds` ago, with an expiry far enough off that only the age can refuse it.
        sign = (seconds, aud) =>
            new SignJWT({ iss: org.orgSlug, iat: now() - seconds, exp: now() + 3600, ...(aud && { aud }) })
                .setProtectedHeader({ alg: 'RS256' })
                .sign(kp.privateKey)
    })

    const verify = (token: string, options: ServiceCallerOptions) => verifyServiceCaller(fakeDb, req(token), options)
    const refused = (token: string, options: ServiceCallerOptions) =>
        expect(verify(token, options)).rejects.toBeInstanceOf(AuthRequiredError)

    // With an audience SSSB allows 15 minutes, without one 5; the clock allowance is half a minute either way.
    for (const [label, aud, kitLimit, extra] of [
        ['with an audience', SERVICE_JWT_AUDIENCE, 15 * 60, {}],
        ['with no audience', undefined, 5 * 60, { allowNoAudience: true }],
    ] as const) {
        describe(label, () => {
            test("a token older than the route's limit and younger than SSSB's is refused, with the same 401", async () => {
                const token = await sign(3 * 60, aud)
                expect((await verify(token, extra)).keyId).toBe(keyId)
                const refusal = await verify(token, { ...extra, maxTokenAge: 120 }).catch((error: unknown) => error)
                expect(refusal).toBeInstanceOf(AuthRequiredError)
                // The same as a token too old for SSSB itself.
                const tooOld = await verify(await sign(kitLimit + 120, aud), extra).catch((error: unknown) => error)
                expect(refusal).toEqual(tooOld)
                // Younger than the route's limit, it passes.
                expect((await verify(await sign(60, aud), { ...extra, maxTokenAge: 120 })).keyId).toBe(keyId)
            })

            test("a limit above SSSB's never admits an older token", async () => {
                const token = await sign(kitLimit + 120, aud)
                for (const maxTokenAge of [kitLimit + 600, 24 * 3600, Number.MAX_SAFE_INTEGER, Number.MAX_VALUE]) {
                    await refused(token, { ...extra, maxTokenAge })
                }
                // And changes nothing for one SSSB admits.
                expect(
                    (await verify(await sign(kitLimit - 120, aud), { ...extra, maxTokenAge: kitLimit * 10 })).keyId,
                ).toBe(keyId)
            })
        })
    }

    test('a value that cannot be a limit throws, never a 401 and never a pass, whether or not a token is sent', async () => {
        const fresh = await sign(0, SERVICE_JWT_AUDIENCE)
        for (const maxTokenAge of [Number.NaN, 0, -0, -60, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
            await expect(verify(fresh, { maxTokenAge })).rejects.toThrow(TypeError)
            await expect(
                verifyServiceCaller(fakeDb, new Request('http://localhost/x'), { maxTokenAge }),
            ).rejects.toThrow(TypeError)
        }
        for (const maxTokenAge of ['120', null, {}]) {
            await expect(verify(fresh, { maxTokenAge } as unknown as ServiceCallerOptions)).rejects.toThrow(TypeError)
        }
        // Read once: a getter that answers a bad value and then nothing is still refused.
        let reads = 0
        const shifty = {
            get maxTokenAge() {
                return reads++ === 0 ? Number.NaN : undefined
            },
        }
        await expect(verify(fresh, shifty)).rejects.toThrow(TypeError)
        for (const allowNoAudience of ['true', 1, null]) {
            await expect(verify(fresh, { allowNoAudience } as unknown as ServiceCallerOptions)).rejects.toThrow(
                TypeError,
            )
        }
    })
})
