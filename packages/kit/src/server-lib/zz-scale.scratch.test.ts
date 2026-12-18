import { Kysely, sql } from 'kysely'
import { it } from 'vitest'
import { openPglite, PGliteDialect } from '../adapters/fake/pglite-dialect'
import { family } from '../db/family'
import { migrateRegistryToLatest } from '../db/migrate'
import { migrations } from '../db/migrations'
import { FRAMEWORK_PERSON_COLUMNS, personCandidates } from '../db/personal-data-replay'
import type { DB } from '../db/schema'
import type { DbPort } from '../ports/db'

const N = Number(process.env['SCALE_N'] ?? 200_000)

it('measures the candidate scan', { timeout: 3_600_000 }, async () => {
    const client = openPglite()
    const db = new Kysely<DB>({ dialect: new PGliteDialect(client) })
    const port: DbPort = {
        isolation: family.isolation,
        getDb: () => db,
        withTenant: (t, fn) => family.runWithTenant(db, t, fn),
        ready: () => Promise.resolve(),
        migrateToLatest: () => Promise.resolve(),
    }
    await migrateRegistryToLatest(db, migrations)
    const t = (await db.insertInto('tenants').values({ slug: 'harbor', name: 'H' }).returning('id').executeTakeFirstOrThrow()).id
    const o = (await db.insertInto('organizations').values({ tenant_id: t, slug: 'depot', name: 'd' }).returning('id').executeTakeFirstOrThrow()).id
    let s = Date.now()
    await sql`INSERT INTO audit_events (tenant_id, org_id, actor_user_id, action, subject_type, subject_id)
        SELECT ${t}::uuid, ${o}::uuid, 'user_' || (g % 10000), 'x.y', 'Thing', gen_random_uuid()::text FROM generate_series(1, ${N}) g`.execute(db)
    console.log('seeded', N, 'in', Date.now() - s, 'ms')
    s = Date.now()
    const found = await personCandidates(port, t, FRAMEWORK_PERSON_COLUMNS)
    console.log('value-keyed scan', Date.now() - s, 'ms', found.ids.size, found.emails.size)
    s = Date.now()
    let after: string | null = null
    let pages = 0
    const ids = new Set<string>()
    for (;;) {
        const rows: { id: string; a: string; b: string | null }[] = await port.withTenant(t, (trx) =>
            trx.selectFrom('audit_events').select(['id', 'actor_user_id as a', 'subject_id as b']).where('tenant_id', '=', t)
                .$if(after !== null, (q) => q.where('id', '>', after!)).orderBy('id').limit(5000).execute())
        pages++
        for (const r of rows) { ids.add(r.a); if (r.b) ids.add(r.b) }
        if (rows.length < 5000) break
        after = rows[rows.length - 1]!.id
    }
    console.log('id-keyed scan', Date.now() - s, 'ms', pages, 'pages', ids.size)
    await client.close()
})
