import { generateKeyPairSync, sign } from 'node:crypto'
import type { DbPort } from '@sssb/kit/ports/db'

const base64url = (value: string | Buffer) => Buffer.from(value).toString('base64url')

/**
 * Registers a key for the seed's `frontline` team that an operator named for a caller sending no audience
 * (`no_audience_reason`), as an operator does in SQL, and answers a signer of RS256 tokens with it: `iss` the team, issued
 * now and good for a minute, less whatever `claims` override. Here rather than in a route's test, which may not take the
 * raw database handle that registering a key needs. Signed by hand: the showcase takes no JWT library of its own.
 */
export async function namedServiceKey(db: DbPort): Promise<(claims: Record<string, unknown>) => Promise<string>> {
    await db.ready()
    const org = await db
        .getDb()
        .selectFrom('organizations')
        .innerJoin('tenants', 'tenants.id', 'organizations.tenant_id')
        .select(['organizations.id as orgId', 'organizations.tenant_id as tenantId'])
        .where('organizations.slug', '=', 'frontline')
        .where('tenants.slug', '=', 'northwind')
        .executeTakeFirstOrThrow()
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
    await db
        .getDb()
        .insertInto('service_keys')
        .values({
            tenant_id: org.tenantId,
            org_id: org.orgId,
            public_key_pem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
            no_audience_reason: 'the old partner system',
        })
        .execute()
    return async (claims) => {
        const now = Math.floor(Date.now() / 1000)
        const head = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))
        const body = base64url(JSON.stringify({ iss: 'frontline', iat: now, exp: now + 60, ...claims }))
        return `${head}.${body}.${base64url(sign('RSA-SHA256', Buffer.from(`${head}.${body}`), privateKey))}`
    }
}
