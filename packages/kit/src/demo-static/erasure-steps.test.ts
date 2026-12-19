import { Kysely, sql } from 'kysely'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { openPglite, PGliteDialect } from '../adapters/fake/pglite-dialect'
import { migrateRegistryToLatest } from '../db/migrate'
import { migrations } from '../db/migrations'
import type { DB } from '../db/schema'
import { erasureOf } from './personal-data-twin'

/**
 * The static demo's erasure (`erasureOf`, ./personal-data-twin.ts, run by the world's `runDuePersonalData`) stands in
 * for `sssb_erase_person`, the database function migration 0023 defined and later ones redefine. Each of the function's
 * steps, a DELETE or an UPDATE of one table, read from the function as the framework's migrations leave it, is named
 * here: what the twin does for it, or why the demo has nothing to do. A step a later migration adds fails this file
 * until the twin takes it or it is named as not in the demo.
 */
const STEPS: Record<string, { twin: keyof ReturnType<typeof erasureOf> } | { notInTheDemo: string }> = {
    'delete notifications': { twin: 'notifications' },
    'update notifications': { twin: 'notifications' },
    'delete notification_prefs': { twin: 'notifPrefs' },
    'delete people_directory': { twin: 'directory' },
    'update people_directory': { twin: 'directory' },
    'delete personal_tokens': { twin: 'tokens' },
    'update agreement_acceptances': { twin: 'acceptances' },
    'update audit_events': { twin: 'audit' },
    'update jobs': { twin: 'jobs' },
    'update webhook_deliveries': { twin: 'deliveries' },
    'update inbound_emails': { twin: 'inbound' },
    'update personal_data_requests': { twin: 'requests' },
    'delete cli_login_codes': { notInTheDemo: 'the demo has no command-line login, so no code names anyone' },
    'delete device_logins': { notInTheDemo: 'the demo has no device login, so no request names anyone' },
    'delete device_login_rates': { notInTheDemo: 'the demo has no device login page to count lookups on' },
    'update job_schedules': {
        notInTheDemo: "the demo's schedules record no creator (the seed and teamSchedules make them)",
    },
    'update webhook_endpoints': { notInTheDemo: "the demo's endpoints record no creator" },
}

let db: Kysely<DB>

beforeAll(async () => {
    db = new Kysely<DB>({ dialect: new PGliteDialect(openPglite()) })
    await migrateRegistryToLatest(db, migrations)
}, 120_000)

afterAll(async () => {
    await db.destroy()
})

describe("the demo's erasure", () => {
    it('takes every step of sssb_erase_person, or names why the demo has nothing to do for it', async () => {
        const { rows } = await sql<{ definition: string }>`
            SELECT pg_get_functiondef('public.sssb_erase_person(text, text[], text, text)'::regprocedure) AS definition
        `.execute(db)
        const definition = rows[0]!.definition
        const steps = [
            ...new Set(
                [...definition.matchAll(/\b(DELETE FROM|UPDATE)\s+public\.(\w+)/g)].map(
                    ([, verb, table]) => `${verb === 'UPDATE' ? 'update' : 'delete'} ${table}`,
                ),
            ),
        ].sort()
        expect(steps.length).toBeGreaterThan(10)
        expect(steps).toEqual(Object.keys(STEPS).sort())
        const twin = erasureOf({
            personId: 'p',
            emails: ['p@example.test'],
            pseudonym: 'erased:a',
            unlinked: 'erased:b',
        })
        for (const [step, handled] of Object.entries(STEPS)) {
            if ('twin' in handled) expect(typeof twin[handled.twin], step).toBe('function')
        }
    })
})
