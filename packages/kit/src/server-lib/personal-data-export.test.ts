import { personalData } from '@sssb/app-config/personal-data'
import { strFromU8, unzipSync } from 'fflate'
import { Kysely } from 'kysely'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { openPglite, PGliteDialect } from '../adapters/fake/pglite-dialect'
import { FRAMEWORK_EXPORT_COLUMNS, FRAMEWORK_EXPORT_SECTIONS } from '../core/personal-data-copy'
import type { AppPersonalData, PersonalDataPolicy } from '../core/personal-data'
import { family } from '../db/family'
import { migrateRegistryToLatest } from '../db/migrate'
import { migrations } from '../db/migrations'
import {
    getPersonalDataRequest,
    newErasureToken,
    openPersonalDataRequest,
    transitionPersonalDataRequest,
} from '../db/personal-data'
import { runDuePersonalDataRequests } from '../db/personal-data-drain'
import type { DB } from '../db/schema'
import type { Account, AuthPort, Membership } from '../ports/auth'
import type { DbPort } from '../ports/db'
import type { EmailMessage } from '../ports/email'
import { DatabaseUnavailableError, ForbiddenError, NotFoundError, PreconditionFailedError } from '../ports/errors'
import type { StoragePort } from '../ports/storage'
import {
    downloadExport,
    PERSONAL_DATA_EXPORT_MAX_BYTES,
    PERSONAL_DATA_EXPORT_SETTLE_MS,
    PERSONAL_DATA_EXPORT_TTL_MS,
    PERSONAL_DATA_EXPORT_URL_SECONDS,
    PersonalDataExportUnavailableError,
    type PersonalDataActor,
    type PersonalDataDeps,
    requestErasure,
    requestExport,
    runPersonalDataRequest,
} from './personal-data'

// An export (a copy of a person's data, safeinsights/sssb#101) on pglite, against the fixture's inventory (dockets,
// docket_stamps, docket_watches) and catalog, with a recording auth port and an in-memory store. `withTenant` runs as
// `app_user`, so the grants and policies hold as on real Postgres.

// The email channel runs inline, so the email that says a copy is ready can be read; its copy is the key and values.
vi.mock('./defer', () => ({ deferAfterResponse: async (_label: string, fn: () => Promise<void>) => fn() }))
vi.mock('next-intl/server', () => ({
    getTranslations:
        async ({ locale }: { locale: string }) =>
        (key: string, values?: Record<string, string>) =>
            `${locale}:${key}${values ? JSON.stringify(values) : ''}`,
}))
// A test can act just before an audit event is written (the run records `-exported` right before its move to done).
const auditHook = vi.hoisted(() => ({ before: null as ((action: string) => Promise<void>) | null }))
vi.mock('../db/audit', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../db/audit')>()
    return {
        ...actual,
        recordAuditEvent: async (...args: Parameters<typeof actual.recordAuditEvent>) => {
            await auditHook.before?.(args[1].action)
            return actual.recordAuditEvent(...args)
        },
        recordAuditEventIn: async (...args: Parameters<typeof actual.recordAuditEventIn>) => {
            await auditHook.before?.(args[2].action)
            return actual.recordAuditEventIn(...args)
        },
    }
})

// A test can make the next check for an open erasure throw (the run checks three times; the last after `done`).
const checkFault = vi.hoisted(() => ({ failNext: false }))
vi.mock('../db/personal-data-export', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../db/personal-data-export')>()
    return {
        ...actual,
        openRequestOf: async (...args: Parameters<typeof actual.openRequestOf>) => {
            if (checkFault.failNext) {
                checkFault.failNext = false
                throw new Error('connection reset')
            }
            return actual.openRequestOf(...args)
        },
    }
})

let db: Kysely<DB>
let port: DbPort
let harbor: string
let lakeside: string
const orgs: Record<string, string> = {}

const T0 = new Date('2026-12-01T12:00:00.000Z')
const at = (ms: number) => new Date(T0.getTime() + ms)
const SECRET = 'whsec-never-in-a-copy'

beforeAll(async () => {
    db = new Kysely<DB>({ dialect: new PGliteDialect(openPglite()) })
    await migrateRegistryToLatest(db, migrations)
    harbor = (
        await db
            .insertInto('tenants')
            .values({ slug: 'harbor', name: 'Harbor' })
            .returning('id')
            .executeTakeFirstOrThrow()
    ).id
    for (const [slug, name] of [
        ['depot', 'Depot'],
        ['annex', 'Annex'],
        ['steward', 'Steward'],
    ] as const) {
        const org = await db
            .insertInto('organizations')
            .values({ tenant_id: harbor, slug, name })
            .returning('id')
            .executeTakeFirstOrThrow()
        orgs[slug] = org.id
    }
    lakeside = (
        await db
            .insertInto('tenants')
            .values({ slug: 'lakeside', name: 'Lakeside' })
            .returning('id')
            .executeTakeFirstOrThrow()
    ).id
    orgs['wharf'] = (
        await db
            .insertInto('organizations')
            .values({ tenant_id: lakeside, slug: 'wharf', name: 'Wharf' })
            .returning('id')
            .executeTakeFirstOrThrow()
    ).id
    port = {
        isolation: family.isolation,
        getDb: () => db,
        withTenant: (tenantId, fn) => family.runWithTenant(db, tenantId, fn),
        ready: () => Promise.resolve(),
        migrateToLatest: () => Promise.resolve(),
    }
})

afterAll(async () => {
    await db.destroy()
})

/** An in-memory store that records what it is asked, and can be told to fail a delete. */
function memoryStorage() {
    const objects = new Map<string, { body: Uint8Array; contentType: string }>()
    const failures = { delete: 0 }
    const signed: { key: string; seconds: number | undefined }[] = []
    const storage = {
        async put(key: string, body: Uint8Array | string, contentType: string) {
            objects.set(key, { body: typeof body === 'string' ? new TextEncoder().encode(body) : body, contentType })
        },
        async get(key: string) {
            return objects.get(key) ?? null
        },
        async getSignedDownloadUrl(key: string, seconds?: number) {
            signed.push({ key, seconds })
            return `https://store.example.test/${key}?expires=${seconds}`
        },
        async delete(keys: readonly string[]) {
            if (failures.delete > 0) {
                failures.delete -= 1
                throw new Error('store unavailable')
            }
            for (const key of keys) objects.delete(key)
        },
        async list(prefix: string) {
            return [...objects.keys()].filter((key) => key.startsWith(prefix)).sort()
        },
        createUploadTarget: () => Promise.reject(new Error('not used')),
        copy: () => Promise.reject(new Error('not used')),
        head: () => Promise.reject(new Error('not used')),
    } satisfies StoragePort
    return { objects, failures, signed, storage }
}

const member = (id: string, role: Membership['role'] = 'member'): Membership => ({
    id,
    name: id,
    email: `${id}@example.test`,
    role,
    status: 'active',
})

/** The auth port the service is handed: the accounts it finds, in harbor only. */
function recordingAuth() {
    const accounts = new Map<string, Account>()
    return {
        accounts,
        auth: {
            async findAccount(tenantSlug: string, lookup: { id: string } | { email: string }) {
                if (tenantSlug !== 'harbor') return null
                if ('id' in lookup) return accounts.get(lookup.id) ?? null
                const email = lookup.email.toLowerCase()
                return [...accounts.values()].find((account) => account.emails.includes(email)) ?? null
            },
            // In no team, unless a test says otherwise.
            memberOrgs: (async () => []) as AuthPort['memberOrgs'],
            revokeInvites: async () => 0,
            removeFromOrgs: async () => 0,
            deleteAccount: async () => 'deleted' as const,
            listMembers: async (orgSlug: string) =>
                orgSlug === 'steward' ? [member('fixture-steward', 'admin')] : [member('fixture-lead', 'admin')],
        },
    }
}

let auth: ReturnType<typeof recordingAuth>
let store: ReturnType<typeof memoryStorage>
let sent: EmailMessage[]
let counter = 0

beforeEach(() => {
    auth = recordingAuth()
    store = memoryStorage()
    sent = []
    auditHook.before = null
    checkFault.failNext = false
})

/**
 * Every stored object of the export: its copies, stored at `personal-data/<tenant>/<request>/<uuid>.zip`, matched by the
 * `personal-data/<tenant>/<request>` prefix alone, so a copy stored at any other key that starts with it counts too.
 */
const copiesOf = (requestId: string) =>
    [...store.objects.keys()].filter((key) => key.startsWith(`personal-data/${harbor}/${requestId}`)).sort()

/** Waits for a condition a run sets in the background. */
async function until(condition: () => boolean | Promise<boolean>) {
    for (let i = 0; i < 400; i += 1) {
        if (await condition()) return
        await new Promise((resolve) => setTimeout(resolve, 5))
    }
    throw new Error('the condition never held')
}

const OPERATOR: PersonalDataActor = { userId: 'fixture-steward', credential: { kind: 'session', id: null } }
const self = (userId: string): PersonalDataActor => ({ userId, credential: { kind: 'session', id: null } })

const withPolicy = (policy: Partial<PersonalDataPolicy>, extra: Partial<AppPersonalData> = {}): AppPersonalData => ({
    ...personalData,
    ...extra,
    policy: { ...personalData.policy, ...policy },
})

function deps(
    overrides: Partial<PersonalDataDeps> & { locale?: 'en' | 'es' } = {},
): PersonalDataDeps & { locale?: 'en' | 'es' } {
    const { locale = 'es', ...rest } = overrides
    return {
        db: port,
        auth: auth.auth,
        storage: store.storage,
        erasureLog: null,
        inventory: personalData,
        notify: {
            db: port,
            email: {
                send: async (message: EmailMessage) => {
                    sent.push(message)
                },
            },
            sms: async () => undefined,
            resolveLocale: () => locale,
        },
        publicOrigin: () => 'https://app.example.test',
        ...rest,
    }
}

/** A fresh person of harbor with two addresses. */
function newPerson(): string {
    counter += 1
    const id = `fixture-export-${counter}`
    auth.accounts.set(id, {
        id,
        name: `Person ${counter}`,
        emails: [`e${counter}@example.test`, `E${counter}b@Example.test`],
    })
    return id
}

const ask = (subjectUserId: string, by: 'self' | 'operator' = 'self', d: PersonalDataDeps = deps(), now = T0) =>
    requestExport(d, {
        tenantId: harbor,
        orgId: orgs['depot']!,
        actor: by === 'self' ? self(subjectUserId) : OPERATOR,
        by,
        subjectUserId,
        now,
    })

async function auditRows(requestId: string) {
    return db
        .selectFrom('audit_events')
        .select(['action', 'actor_user_id', 'org_id', 'detail'])
        .where('subject_type', '=', 'PersonalDataRequest')
        .where('subject_id', '=', requestId)
        .orderBy('at', 'asc')
        .orderBy('id', 'asc')
        .execute()
}

/** An erasure of the person, open: held (`requestExport` refuses beside it), or running (no export runs beside it). */
async function openErasure(subjectUserId: string, state: 'held' | 'running' = 'held') {
    await openPersonalDataRequest(port, harbor, {
        kind: 'erase',
        subjectUserId,
        subjectEmails: [],
        requestedBy: 'fixture-steward',
        state,
        pseudonym: newErasureToken(),
        unlinked: newErasureToken(),
    })
}

const unzip = (body: Uint8Array) =>
    Object.fromEntries(Object.entries(unzipSync(body)).map(([path, bytes]) => [path, strFromU8(bytes)]))

describe('requestExport', () => {
    it("opens the person's own export, due at once, with no replacements, and records it as them", async () => {
        const person = newPerson()
        const { request, created } = await ask(person)
        expect(created).toBe(true)
        expect(request).toMatchObject({
            kind: 'export',
            state: 'requested',
            subjectUserId: person,
            subjectEmails: [`e${counter}@example.test`, `e${counter}b@example.test`],
            requestedBy: person,
            pseudonym: null,
            unlinked: null,
            nextRunAt: T0.toISOString(),
        })
        expect(await auditRows(request.id)).toEqual([
            {
                action: 'personal-data.export-requested',
                actor_user_id: person,
                org_id: orgs['depot'],
                detail: { by: 'self' },
            },
        ])
    })

    it('converges on the open export: a second ask, and an operator asking for it, get the first back', async () => {
        const person = newPerson()
        const first = await ask(person)
        const again = await ask(person)
        const operator = await ask(person, 'operator')
        expect(again).toEqual({ request: first.request, created: false })
        expect(operator).toEqual({ request: first.request, created: false })
        expect(await auditRows(first.request.id)).toHaveLength(1)
    })

    it('lets an operator ask for a copy for a person, whatever selfExport says', async () => {
        const person = newPerson()
        const { request, created } = await ask(
            person,
            'operator',
            deps({ inventory: withPolicy({ selfExport: false }) }),
        )
        expect(created).toBe(true)
        expect(request.requestedBy).toBe('fixture-steward')
        expect((await auditRows(request.id))[0]).toMatchObject({
            actor_user_id: 'fixture-steward',
            detail: { by: 'operator' },
        })
    })

    it("refuses a person's own ask under selfExport: false, and an ask for someone else as `self`", async () => {
        const person = newPerson()
        await expect(ask(person, 'self', deps({ inventory: withPolicy({ selfExport: false }) }))).rejects.toThrow(
            ForbiddenError,
        )
        await expect(
            requestExport(deps(), {
                tenantId: harbor,
                orgId: orgs['depot']!,
                actor: self('fixture-other'),
                by: 'self',
                subjectUserId: person,
            }),
        ).rejects.toThrow(ForbiddenError)
    })

    it('a request whose event cannot be written is not made, and a blocked one is not asked for again (safeinsights/sssb#613)', async () => {
        const person = newPerson()
        const refuse = async (attempt: () => Promise<unknown>) => {
            auditHook.before = async () => {
                throw new Error('connection reset')
            }
            await expect(attempt()).rejects.toThrow('connection reset')
            auditHook.before = null
        }
        await refuse(() => ask(person))
        const { request, created } = await ask(person, 'self', deps({ exportMaxBytes: 200 }))
        expect(created).toBe(true)
        await runPersonalDataRequest(port, harbor, request.id, deps({ exportMaxBytes: 200 }), T0)
        await refuse(() => ask(person, 'self', deps(), at(60_000)))
        expect((await getPersonalDataRequest(port, harbor, request.id))!.state).toBe('blocked')
        await ask(person, 'self', deps(), at(60_000))
        expect((await auditRows(request.id)).map((row) => [row.action, row.detail])).toEqual([
            ['personal-data.export-requested', { by: 'self' }],
            ['personal-data.export-requested', { by: 'self', again: true }],
        ])
    })

    it('refuses an org of another tenant, and a person the auth port does not find', async () => {
        const person = newPerson()
        await expect(
            requestExport(deps(), {
                tenantId: harbor,
                orgId: orgs['wharf']!,
                actor: self(person),
                by: 'self',
                subjectUserId: person,
            }),
        ).rejects.toThrow(ForbiddenError)
        await expect(ask('fixture-nobody')).rejects.toThrow(NotFoundError)
    })

    it('refuses while an erasure of the person is open, and opens nothing (gate probe: red without the check)', async () => {
        const person = newPerson()
        await openErasure(person)
        await expect(ask(person)).rejects.toThrow(PreconditionFailedError)
        const exports = await db
            .selectFrom('personal_data_requests')
            .select('id')
            .where('subject_user_id', '=', person)
            .where('kind', '=', 'export')
            .execute()
        expect(exports).toEqual([])
    })

    it('refuses with PersonalDataExportUnavailableError when the app stores no files, before anything is written', async () => {
        const person = newPerson()
        const refused = ask(person, 'self', deps({ storage: null }))
        await expect(refused).rejects.toThrow(PersonalDataExportUnavailableError)
        await expect(refused).rejects.toMatchObject({ name: 'PersonalDataExportUnavailableError' })
        const exports = await db
            .selectFrom('personal_data_requests')
            .select('id')
            .where('subject_user_id', '=', person)
            .execute()
        expect(exports).toEqual([])
    })
})

/** The person's rows across the framework's tables and the fixture's, in two teams, beside another person's. */
async function seedRows(person: string, email: string) {
    const depot = orgs['depot']!
    const annex = orgs['annex']!
    await db
        .insertInto('dockets')
        .values([
            { tenant_id: harbor, org_id: depot, label: 'mine in depot', body: 'b1', created_by_user_id: person },
            { tenant_id: harbor, org_id: annex, label: 'mine in annex', body: 'b2', created_by_user_id: person },
            { tenant_id: harbor, org_id: depot, label: 'not mine', body: 'b3', created_by_user_id: 'fixture-other' },
        ])
        .execute()
    // Matched by address alone: another person stamped it, on the person's address.
    await db
        .insertInto('docket_stamps')
        .values({
            tenant_id: harbor,
            org_id: depot,
            stamped_by: 'fixture-other',
            stamper_email: email.toUpperCase(),
            remark: 'stamped',
        })
        .execute()
    await db
        .insertInto('notifications')
        .values({
            tenant_id: harbor,
            org_id: depot,
            recipient_user_id: person,
            kind: 'org.invited',
            payload: { org: 'Depot' },
        })
        .execute()
    await db
        .insertInto('notification_prefs')
        .values({
            tenant_id: harbor,
            org_id: depot,
            user_id: person,
            kind: 'job.completed',
            channel: 'email',
            enabled: false,
        })
        .execute()
    const agreement = await db
        .insertInto('agreements')
        .values({ tenant_id: harbor, kind: 'terms', title: 'Terms', body_md: '# Terms', gating: 'required' })
        .returning('id')
        .executeTakeFirstOrThrow()
    await db
        .insertInto('agreement_acceptances')
        .values({
            tenant_id: harbor,
            agreement_id: agreement.id,
            agreement_version: 1,
            user_id: person,
            metadata: { userAgent: 'ua' },
        })
        .execute()
    await db
        .insertInto('audit_events')
        .values({
            tenant_id: harbor,
            org_id: annex,
            actor_user_id: person,
            action: 'job.submitted',
            subject_type: 'Job',
            detail: { note: 'kept out' },
        })
        .execute()
    await db
        .insertInto('jobs')
        .values({
            tenant_id: harbor,
            org_id: depot,
            kind: 'fixture-run',
            payload: { hidden: 'payload' },
            requested_by: person,
        })
        .execute()
    await db
        .insertInto('job_schedules')
        .values({
            tenant_id: harbor,
            org_id: depot,
            kind: 'fixture-run',
            spec: { every: 'hour' },
            next_run_at: T0,
            created_by: person,
        })
        .execute()
    // A URL can carry a credential (userinfo, a token in its query or fragment): the copy keeps none of it.
    await db
        .insertInto('webhook_endpoints')
        .values([
            {
                tenant_id: harbor,
                org_id: depot,
                url: 'https://hook-user:hook-pass@hooks.example.test/in?token=tok-in-query#tok-in-fragment',
                secret: SECRET,
                event_kinds: ['job.completed'],
                created_by: person,
            },
            {
                tenant_id: harbor,
                org_id: depot,
                url: 'not a url tok-unparsable',
                secret: SECRET,
                event_kinds: ['job.failed'],
                created_by: person,
            },
        ])
        .execute()
    await db
        .insertInto('inbound_emails')
        .values({
            tenant_id: harbor,
            org_id: null,
            from_email: email,
            to_email: 'desk@app.example.test',
            subject: 'Hello',
            body_text: 'Mail body',
        })
        .execute()
    // What the directory recorded of them in one team, under a provider binding the copy leaves out.
    await db
        .insertInto('people_directory')
        .values({
            tenant_id: harbor,
            org_id: depot,
            user_id: person,
            provider_org_id: 'org_provider_depot',
            name: 'Seen Person',
            email,
            first_seen_at: '2026-12-01T09:00:00.000Z',
            last_seen_at: '2026-12-02T09:00:00.000Z',
        })
        .execute()
}

type SectionFile = {
    title: string
    description: string
    teams: { team: { slug: string; name: string }; rows: Record<string, unknown>[] }[]
    rows: Record<string, unknown>[]
}

describe('the export run', () => {
    it("makes the person's copy: account, every section by team, the hook's part, a README in their locale, and tells them", async () => {
        const person = newPerson()
        const email = `e${counter}@example.test`
        await seedRows(person, email)
        const inventory: AppPersonalData = {
            ...personalData,
            export: async ({ subject, pass }) => ({
                sections: {
                    dockets: [{ label: 'from the hook', org_id: orgs['annex'] }],
                    extras: [{ note: `for ${subject.userId}`, pass, pseudonym: subject.pseudonym }],
                },
                files: [{ path: 'notes/a.txt', contentType: 'text/plain', body: new TextEncoder().encode('a file') }],
            }),
        }
        const d = deps({ inventory })
        const { request } = await ask(person, 'self', d)
        expect(await runPersonalDataRequest(port, harbor, request.id, d, T0)).toEqual({ outcome: 'done' })

        const done = await getPersonalDataRequest(port, harbor, request.id)
        // A key of its own per run, under the export's prefix, and the only object there.
        const key = done!.artifactKey!
        expect(key).toMatch(new RegExp(`^personal-data/${harbor}/${request.id}/[^/]+\\.zip$`))
        expect(copiesOf(request.id)).toEqual([key])
        const expiresAt = at(PERSONAL_DATA_EXPORT_TTL_MS).toISOString()
        expect(done).toMatchObject({
            state: 'done',
            artifactKey: key,
            expiresAt,
            nextRunAt: expiresAt,
            subjectUserId: person,
        })
        expect(store.objects.get(key)?.contentType).toBe('application/zip')

        const files = unzip(store.objects.get(key)!.body)
        expect(Object.keys(files).sort()).toEqual(
            [
                'README.html',
                'account.json',
                'files/notes/a.txt',
                ...[
                    'activity',
                    'agreements',
                    'docketStamps',
                    'docketWatches',
                    'dockets',
                    'extras',
                    'inboundMail',
                    'jobs',
                    'notificationPreferences',
                    'notifications',
                    'peopleDirectory',
                    'personalTokens',
                    'schedules',
                    'webhookEndpoints',
                ].map((section) => `sections/${section}.json`),
            ].sort(),
        )
        expect(JSON.parse(files['account.json']!)).toEqual({
            name: `Person ${counter}`,
            emails: [email, `e${counter}b@example.test`],
        })
        expect(files['files/notes/a.txt']).toBe('a file')

        const section = (name: string) => JSON.parse(files[`sections/${name}.json`]!) as SectionFile
        // Grouped by team, the teams in slug order; the hook's rows merged into the inventory's section of that name.
        const dockets = section('dockets')
        expect(dockets.title).toBe('Expedientes')
        expect(dockets.teams.map((group) => group.team)).toEqual([
            { slug: 'annex', name: 'Annex' },
            { slug: 'depot', name: 'Depot' },
        ])
        expect(dockets.teams[0]!.rows.map((row) => row['label']).sort()).toEqual(['from the hook', 'mine in annex'])
        expect(dockets.teams[1]!.rows.map((row) => row['label'])).toEqual(['mine in depot'])
        expect(Object.keys(dockets.teams[1]!.rows[0]!).sort()).toEqual(
            ['body', 'created_at', 'due_on', 'id', 'label', 'org_id', 'status'].sort(),
        )
        expect(dockets.rows).toEqual([])
        expect(section('docketStamps').teams[0]!.rows[0]).toMatchObject({ remark: 'stamped' })
        expect(section('extras')).toMatchObject({
            title: 'extras',
            rows: [{ note: `for ${person}`, pass: 'first', pseudonym: '' }],
        })
        // A row with no team (an acceptance, mail with no org) is in `rows`; framework labels come from the kit catalog.
        expect(section('agreements')).toMatchObject({
            title: 'Acuerdos',
            teams: [],
            rows: [{ kind: 'terms', title: 'Terms', version: 1, metadata: { userAgent: 'ua' } }],
        })
        expect(section('inboundMail').rows).toMatchObject([
            { subject: 'Hello', body_text: 'Mail body', from_email: email },
        ])
        expect(section('activity').teams[0]).toMatchObject({
            team: { slug: 'annex' },
            rows: [{ action: 'job.submitted' }],
        })
        expect(section('activity').teams[0]!.rows[0]).not.toHaveProperty('detail')
        // No other person's identifiers: an event's subject id, a notice's payload.
        expect(Object.keys(section('activity').teams[0]!.rows[0]!).sort()).toEqual(
            ['org_id', 'action', 'subject_type', 'credential_kind', 'at'].sort(),
        )
        expect(section('jobs').teams[0]!.rows[0]).not.toHaveProperty('payload')
        const endpoints = section('webhookEndpoints').teams[0]!.rows
        expect(endpoints.map((row) => row['url']).sort()).toEqual(['https://hooks.example.test/in', null])
        for (const row of endpoints) expect(row).not.toHaveProperty('secret')
        const notice = section('notifications').teams[0]!.rows[0]!
        expect(Object.keys(notice).sort()).toEqual(['created_at', 'kind', 'org_id', 'read_at'])
        // Every framework row holds exactly its section's columns, in order: the one list the static demo's copy is made
        // from too (`@sssb/kit/core/personal-data-copy`).
        for (const name of FRAMEWORK_EXPORT_SECTIONS) {
            const { teams, rows } = section(name)
            for (const row of [...teams.flatMap((group) => group.rows), ...rows]) {
                expect(Object.keys(row), name).toEqual([...FRAMEWORK_EXPORT_COLUMNS[name]])
            }
        }
        // Every section but the tokens (this world mints none) holds a row here, so the loop above judged it.
        const judged = FRAMEWORK_EXPORT_SECTIONS.filter((name) => {
            const { teams, rows } = section(name)
            return rows.length > 0 || teams.some((group) => group.rows.length > 0)
        })
        expect(judged).toEqual(FRAMEWORK_EXPORT_SECTIONS.filter((name) => name !== 'personalTokens'))
        expect(typeof notice['created_at']).toBe('string')
        // The directory's row, by team: their name and address and when they were seen, never the team's binding.
        expect(section('peopleDirectory').teams).toEqual([
            {
                team: { slug: 'depot', name: 'Depot' },
                rows: [
                    {
                        org_id: expect.any(String),
                        name: 'Seen Person',
                        email,
                        first_seen_at: '2026-12-01T09:00:00.000Z',
                        last_seen_at: '2026-12-02T09:00:00.000Z',
                    },
                ],
            },
        ])

        // In the person's locale, escaped, naming every section; nothing anywhere names the product or holds a secret.
        expect(files['README.html']).toContain('<html lang="es">')
        expect(files['README.html']).toContain('Una copia de tus datos')
        expect(files['README.html']).toContain(
            '<code>sections/inboundMail.json</code>: <strong>Correo que enviaste</strong>',
        )
        for (const [path, text] of Object.entries(files)) {
            expect(text.toLowerCase(), path).not.toContain('sssb')
            expect(text, path).not.toContain(SECRET)
            expect(text, path).not.toContain('hook-pass')
            expect(text, path).not.toContain('tok-')
            expect(text, path).not.toContain('kept out')
            expect(text, path).not.toContain('not mine')
        }

        expect((await auditRows(request.id)).map((row) => [row.action, row.actor_user_id])).toEqual([
            ['personal-data.export-requested', person],
            ['personal-data.exported', person],
        ])
        // Told in-app and by email, which links to their page, never to the copy.
        const notices = await db
            .selectFrom('notifications')
            .select(['recipient_user_id', 'org_id', 'payload'])
            .where('kind', '=', 'personal-data.export-ready')
            .where('recipient_user_id', '=', person)
            .execute()
        expect(notices).toEqual([
            {
                recipient_user_id: person,
                org_id: orgs['depot'],
                payload: { requestId: request.id, expiresAt: at(PERSONAL_DATA_EXPORT_TTL_MS).toISOString() },
            },
        ])
        expect(sent).toHaveLength(1)
        expect(sent[0]!.to).toBe(email)
        expect(sent[0]!.html).toContain('https://app.example.test/es/profile')
        expect(sent[0]!.html).toContain('es:notifications.actionPersonalDataExportReady')
        expect(sent[0]!.html).not.toContain('store.example.test')
    })

    it('labels the copy in the default locale when no locale is known for the person', async () => {
        const person = newPerson()
        const d = deps({ notify: null })
        const { request } = await ask(person, 'self', d)
        await runPersonalDataRequest(port, harbor, request.id, d, T0)
        const { artifactKey } = (await getPersonalDataRequest(port, harbor, request.id))!
        const files = unzip(store.objects.get(artifactKey!)!.body)
        expect(files['README.html']).toContain('<html lang="en">')
        expect(JSON.parse(files['sections/dockets.json']!).title).toBe('Dockets')
    })

    it('blocks a copy past the size bound: nothing stored, nobody told, not retried; asking again within 7 days re-arms it, with the addresses the person has now', async () => {
        const person = newPerson()
        // The default is 25 MiB of zip; a test's bound is tiny, so even an empty copy is past it.
        expect(PERSONAL_DATA_EXPORT_MAX_BYTES).toBe(25 * 1024 * 1024)
        const d = deps({ exportMaxBytes: 200 })
        const { request } = await ask(person, 'self', d)
        expect(await runPersonalDataRequest(port, harbor, request.id, d, T0)).toEqual({
            outcome: 'blocked',
            reason: 'export.too-large',
        })
        const blocked = await getPersonalDataRequest(port, harbor, request.id)
        expect(blocked).toMatchObject({
            state: 'blocked',
            lastError: 'export.too-large',
            // Kept 7 days for the person to ask again, then cancelled.
            nextRunAt: at(7 * 86_400_000).toISOString(),
            artifactKey: null,
            subjectUserId: person,
        })
        expect(store.objects.size).toBe(0)
        expect(sent).toEqual([])
        // Not retried before then.
        expect(await runPersonalDataRequest(port, harbor, request.id, d, at(7 * 86_400_000 - 1))).toMatchObject({
            outcome: 'skipped',
        })

        auth.accounts.set(person, { id: person, name: 'Renamed', emails: [`now${counter}@example.test`] })
        const again = await ask(person, 'self', deps(), at(60_000))
        expect(again.created).toBe(false)
        expect(again.request).toMatchObject({
            id: request.id,
            state: 'requested',
            attempts: 0,
            lastError: null,
            nextRunAt: at(60_000).toISOString(),
            subjectEmails: [`now${counter}@example.test`],
        })
        expect(await runPersonalDataRequest(port, harbor, request.id, deps(), at(60_000))).toEqual({ outcome: 'done' })
    })

    it('cancels a blocked export nobody asked for again within 7 days, forgetting the person once its cleanup finds no copy', async () => {
        const person = newPerson()
        const d = deps({ exportMaxBytes: 200 })
        const { request } = await ask(person, 'self', d)
        expect((await runPersonalDataRequest(port, harbor, request.id, d, T0)).outcome).toBe('blocked')
        const listed: string[] = []
        await runDuePersonalDataRequests(
            port,
            at(7 * 86_400_000),
            async (_tenantId, requestId) => {
                listed.push(requestId)
                return 'ran'
            },
            undefined,
            ['export'],
        )
        expect(listed).toContain(request.id)
        expect(await runPersonalDataRequest(port, harbor, request.id, d, at(7 * 86_400_000))).toEqual({
            outcome: 'cancelled',
            reason: 'blocked',
        })
        // Ended: due for its cleanup a minute on, still naming the person.
        expect(await getPersonalDataRequest(port, harbor, request.id)).toMatchObject({
            state: 'cancelled',
            nextRunAt: at(7 * 86_400_000 + 60_000).toISOString(),
            subjectUserId: person,
        })
        expect((await auditRows(request.id)).at(-1)).toMatchObject({
            action: 'personal-data.export-cancelled',
            detail: { reason: 'blocked' },
        })
        // Its cleanup, once the settle window is over, finds nothing under its prefix: the person is forgotten.
        expect(
            await runPersonalDataRequest(
                port,
                harbor,
                request.id,
                d,
                at(7 * 86_400_000 + PERSONAL_DATA_EXPORT_SETTLE_MS),
            ),
        ).toEqual({ outcome: 'deleted' })
        expect(await getPersonalDataRequest(port, harbor, request.id)).toMatchObject({
            state: 'cancelled',
            nextRunAt: null,
            subjectUserId: null,
            subjectEmails: null,
        })
    })

    it('asks for the app context only where the inventory has an export hook (#885)', async () => {
        const person = newPerson()
        const { request } = await ask(person)
        const asked = vi.fn(async () => undefined)
        const hookless: AppPersonalData = {
            policy: personalData.policy,
            tables: personalData.tables,
            noPersonalData: personalData.noPersonalData,
            covers: personalData.covers,
        }
        await runPersonalDataRequest(
            port,
            harbor,
            request.id,
            { ...deps({ inventory: hookless }), appContext: asked },
            T0,
        )
        expect(asked).not.toHaveBeenCalled()
    })

    it("hands the app's export hook its server-only seam's appContext as context.app (#885)", async () => {
        const person = newPerson()
        const { request } = await ask(person)
        const hook = vi.fn(async () => ({}))
        await runPersonalDataRequest(
            port,
            harbor,
            request.id,
            deps({ inventory: { ...personalData, export: hook } }),
            T0,
        )
        const { appContext } = await import('@sssb/app-config/server')
        expect(hook).toHaveBeenCalledWith(expect.objectContaining({ app: appContext }))
    })

    it('cancels an export when an erasure of the person is running at its run (gate probe: red without the check)', async () => {
        const person = newPerson()
        const { request } = await ask(person)
        await openErasure(person, 'running')
        // Nothing of the person's is read: the hook is never asked.
        const hook = vi.fn(async () => ({}))
        const d = deps({ inventory: { ...personalData, export: hook } })
        expect(await runPersonalDataRequest(port, harbor, request.id, d, T0)).toEqual({
            outcome: 'cancelled',
            reason: 'erasure',
        })
        expect(hook).not.toHaveBeenCalled()
        expect(await getPersonalDataRequest(port, harbor, request.id)).toMatchObject({
            state: 'cancelled',
            artifactKey: null,
            nextRunAt: at(60_000).toISOString(),
        })
        expect(store.objects.size).toBe(0)
        expect((await auditRows(request.id)).at(-1)).toMatchObject({
            action: 'personal-data.export-cancelled',
            detail: { reason: 'erasure' },
        })
    })

    it('cancels, and deletes the copy it stored, when an erasure started running during the build', async () => {
        const person = newPerson()
        const inventory: AppPersonalData = {
            ...personalData,
            export: async ({ subject }) => {
                await openErasure(subject.userId, 'running')
                return {}
            },
        }
        const d = deps({ inventory })
        const { request } = await ask(person, 'self', d)
        expect(await runPersonalDataRequest(port, harbor, request.id, d, T0)).toEqual({
            outcome: 'cancelled',
            reason: 'erasure',
        })
        expect(store.objects.size).toBe(0)
        expect(sent).toEqual([])
    })

    it('makes the copy when an erasure opened during the build is only held: the person may still have it', async () => {
        const person = newPerson()
        const inventory: AppPersonalData = {
            ...personalData,
            export: async ({ subject }) => {
                await openErasure(subject.userId, 'held')
                return {}
            },
        }
        const d = deps({ inventory })
        const { request } = await ask(person, 'self', d)
        expect(await runPersonalDataRequest(port, harbor, request.id, d, T0)).toEqual({ outcome: 'done' })
        expect(copiesOf(request.id)).toHaveLength(1)
        await expect(
            downloadExport(d, { tenantId: harbor, requestId: request.id, actor: self(person), now: at(60_000) }),
        ).resolves.toMatchObject({ url: expect.any(String) })
    })

    it('cancels an export whose person the auth port no longer finds, and one whose app now stores no files', async () => {
        const gone = newPerson()
        const first = await ask(gone)
        auth.accounts.delete(gone)
        expect(await runPersonalDataRequest(port, harbor, first.request.id, deps(), T0)).toEqual({
            outcome: 'cancelled',
            reason: 'no-account',
        })
        // An ended export keeps its subject until its cleanup has confirmed its copies gone.
        expect(await getPersonalDataRequest(port, harbor, first.request.id)).toMatchObject({
            state: 'cancelled',
            subjectUserId: gone,
        })
        const person = newPerson()
        const second = await ask(person)
        expect(await runPersonalDataRequest(port, harbor, second.request.id, deps({ storage: null }), T0)).toEqual({
            outcome: 'cancelled',
            reason: 'no-storage',
        })
    })

    it('refuses a run whose caller leaves out the erasure log, before anything is read: no replay skipped for want of it', async () => {
        const person = newPerson()
        const { request } = await ask(person)
        // A caller outside the type checker: `erasureLog` is required (null: no log is kept).
        const forgot = { ...deps(), erasureLog: undefined } as unknown as PersonalDataDeps
        expect(await runPersonalDataRequest(port, harbor, request.id, forgot, T0)).toMatchObject({
            outcome: 'failed',
            code: 'storage',
        })
        expect(copiesOf(request.id)).toEqual([])
        expect(await getPersonalDataRequest(port, harbor, request.id)).toMatchObject({
            state: 'requested',
            lastError: 'storage',
        })
        expect(sent).toEqual([])
    })

    it('refuses a hook file whose path could leave files/: the run fails, backed off, and nothing is stored', async () => {
        for (const path of ['../escape.txt', '/abs.txt', 'a\\b.txt', 'a/../../b.txt']) {
            const person = newPerson()
            const inventory: AppPersonalData = {
                ...personalData,
                export: async () => ({ files: [{ path, contentType: 'text/plain', body: new Uint8Array([1]) }] }),
            }
            const d = deps({ inventory })
            const { request } = await ask(person, 'self', d)
            expect(await runPersonalDataRequest(port, harbor, request.id, d, T0), path).toEqual({
                outcome: 'failed',
                state: 'running',
                code: 'export.build',
            })
            expect(await getPersonalDataRequest(port, harbor, request.id)).toMatchObject({
                state: 'running',
                attempts: 1,
                lastError: 'export.build',
            })
        }
        expect(store.objects.size).toBe(0)
    })

    it('refuses two hook files whose paths differ only by case: the run fails export.build, and nothing is stored', async () => {
        const person = newPerson()
        const body = new Uint8Array([1])
        const inventory: AppPersonalData = {
            ...personalData,
            export: async () => ({
                files: [
                    { path: 'Notes/A.txt', contentType: 'text/plain', body },
                    { path: 'notes/a.txt', contentType: 'text/plain', body },
                ],
            }),
        }
        const d = deps({ inventory })
        const { request } = await ask(person, 'self', d)
        expect(await runPersonalDataRequest(port, harbor, request.id, d, T0)).toEqual({
            outcome: 'failed',
            state: 'running',
            code: 'export.build',
        })
        expect(copiesOf(request.id)).toEqual([])
    })

    it('reads only the addresses the person has now: one the request was opened with and the account no longer has is not read', async () => {
        const person = newPerson()
        const kept = `e${counter}@example.test`
        const dropped = `e${counter}b@example.test`
        const { request } = await ask(person)
        // The account dropped its second address after the export was asked for; nobody else holds it.
        auth.accounts.set(person, { id: person, name: `Person ${counter}`, emails: [kept] })
        for (const from of [kept, dropped]) {
            await db
                .insertInto('inbound_emails')
                .values({
                    tenant_id: harbor,
                    org_id: null,
                    from_email: from,
                    to_email: 'desk@app.example.test',
                    subject: `from ${from}`,
                    body_text: 'x',
                })
                .execute()
        }
        expect(await runPersonalDataRequest(port, harbor, request.id, deps(), T0)).toEqual({ outcome: 'done' })
        const { artifactKey } = (await getPersonalDataRequest(port, harbor, request.id))!
        const files = unzip(store.objects.get(artifactKey!)!.body)
        const mail = (JSON.parse(files['sections/inboundMail.json']!) as SectionFile).rows
        expect(mail.map((row) => row['from_email'])).toEqual([kept])
        expect(JSON.parse(files['account.json']!)).toMatchObject({ emails: [kept] })
    })

    it('runs an export once when two runs overlap', async () => {
        const person = newPerson()
        const { request } = await ask(person)
        const outcomes = await Promise.all([
            runPersonalDataRequest(port, harbor, request.id, deps(), T0),
            runPersonalDataRequest(port, harbor, request.id, deps(), T0),
        ])
        expect(outcomes.map((o) => o.outcome).sort()).toEqual(['done', 'skipped'])
        expect((await auditRows(request.id)).filter((row) => row.action === 'personal-data.exported')).toHaveLength(1)
    })
})

/** A done export of a fresh person, made at T0. */
async function doneExport() {
    const person = newPerson()
    const { request } = await ask(person)
    expect(await runPersonalDataRequest(port, harbor, request.id, deps(), T0)).toEqual({ outcome: 'done' })
    const { artifactKey } = (await getPersonalDataRequest(port, harbor, request.id))!
    return { person, id: request.id, key: artifactKey! }
}

describe('downloadExport', () => {
    it('answers the person a link valid for 5 minutes, and records it as them', async () => {
        const { person, id, key } = await doneExport()
        const { url } = await downloadExport(deps(), {
            tenantId: harbor,
            requestId: id,
            actor: self(person),
            now: at(60_000),
        })
        expect(url).toBe(`https://store.example.test/${key}?expires=300`)
        expect(store.signed).toEqual([{ key, seconds: PERSONAL_DATA_EXPORT_URL_SECONDS }])
        expect((await auditRows(id)).at(-1)).toMatchObject({
            action: 'personal-data.export-downloaded',
            actor_user_id: person,
            org_id: orgs['depot'],
        })
    })

    it('answers everyone else, and every copy that is not ready, with the same NotFoundError (gate probe: red without the subject check)', async () => {
        const { person, id } = await doneExport()
        const pending = (await ask(newPerson())).request
        const refused: [string, Parameters<typeof downloadExport>[1], PersonalDataDeps?][] = [
            ['an operator', { tenantId: harbor, requestId: id, actor: OPERATOR }],
            ['another person', { tenantId: harbor, requestId: id, actor: self('fixture-other') }],
            ['another tenant', { tenantId: lakeside, requestId: id, actor: self(person) }],
            [
                'an expired copy',
                { tenantId: harbor, requestId: id, actor: self(person), now: at(PERSONAL_DATA_EXPORT_TTL_MS) },
            ],
            ['a copy not made yet', { tenantId: harbor, requestId: pending.id, actor: self(pending.subjectUserId!) }],
            [
                'an id that names nothing',
                { tenantId: harbor, requestId: '00000000-0000-4000-8000-000000000000', actor: self(person) },
            ],
            ['an id that is not one', { tenantId: harbor, requestId: 'nope', actor: self(person) }],
            ['storage none', { tenantId: harbor, requestId: id, actor: self(person) }, deps({ storage: null })],
        ]
        const messages = new Set<string>()
        for (const [name, input, d] of refused) {
            const error = await downloadExport(d ?? deps(), { now: at(60_000), ...input }).then(
                () => null,
                (e: unknown) => e,
            )
            expect(error, name).toBeInstanceOf(NotFoundError)
            messages.add((error as Error).message)
        }
        expect([...messages]).toHaveLength(1)
        expect(store.signed).toEqual([])
        expect((await auditRows(id)).map((row) => row.action)).not.toContain('personal-data.export-downloaded')
    })
})

describe('expiry', () => {
    it('deletes the copy once its 7 days are up, expires the export and forgets the person (gate probe: red when skipped)', async () => {
        const { id, key } = await doneExport()
        // Not before its time.
        expect(
            await runPersonalDataRequest(port, harbor, id, deps(), at(PERSONAL_DATA_EXPORT_TTL_MS - 1)),
        ).toMatchObject({ outcome: 'skipped' })
        expect(store.objects.has(key)).toBe(true)
        expect(await runPersonalDataRequest(port, harbor, id, deps(), at(PERSONAL_DATA_EXPORT_TTL_MS))).toEqual({
            outcome: 'expired',
        })
        expect(store.objects.has(key)).toBe(false)
        expect(await getPersonalDataRequest(port, harbor, id)).toMatchObject({
            state: 'expired',
            artifactKey: null,
            nextRunAt: null,
            subjectUserId: null,
            subjectEmails: null,
        })
        expect((await auditRows(id)).at(-1)).toMatchObject({ action: 'personal-data.export-expired' })
    })

    it('expires a copy whose delete failed all the same, and deletes it on a later run; a copy already gone is no error', async () => {
        const { id, key } = await doneExport()
        store.failures.delete = 1
        const late = at(PERSONAL_DATA_EXPORT_TTL_MS)
        expect(await runPersonalDataRequest(port, harbor, id, deps(), late)).toEqual({
            outcome: 'failed',
            state: 'expired',
            code: 'export.delete',
        })
        // Expired; the key and the subject kept, and the export due again to delete it.
        const kept = await getPersonalDataRequest(port, harbor, id)
        expect(kept).toMatchObject({
            state: 'expired',
            lastError: 'export.delete',
            artifactKey: key,
            subjectUserId: expect.any(String),
        })
        expect(store.objects.has(key)).toBe(true)
        expect(Date.parse(kept!.nextRunAt!)).toBeGreaterThan(late.getTime())
        expect(await runPersonalDataRequest(port, harbor, id, deps(), new Date(Date.parse(kept!.nextRunAt!)))).toEqual({
            outcome: 'deleted',
        })
        expect(copiesOf(id)).toEqual([])
        // Done 7 days before, so past its settle window: the cleanup's final write.
        expect(await getPersonalDataRequest(port, harbor, id)).toMatchObject({
            state: 'expired',
            artifactKey: null,
            nextRunAt: null,
            lastError: null,
            subjectUserId: null,
        })
        expect((await auditRows(id)).filter((row) => row.action === 'personal-data.export-expired')).toHaveLength(1)

        // A copy already gone: expired, no error.
        const other = await doneExport()
        store.objects.delete(other.key)
        expect(await runPersonalDataRequest(port, harbor, other.id, deps(), late)).toEqual({ outcome: 'expired' })
    })

    it('expires, at its time, every object under the export, the row key and any copy an earlier attempt left', async () => {
        const { id, key } = await doneExport()
        const stray = `personal-data/${harbor}/${id}/an-earlier-attempt.zip`
        await store.storage.put(stray, new Uint8Array([1]), 'application/zip')
        expect(await runPersonalDataRequest(port, harbor, id, deps(), at(PERSONAL_DATA_EXPORT_TTL_MS))).toEqual({
            outcome: 'expired',
        })
        expect(store.objects.has(key)).toBe(false)
        expect(copiesOf(id)).toEqual([])
    })
})

describe('the drain', () => {
    it('runs a due erasure and a due export in one pass, each by its kind', async () => {
        const erased = newPerson()
        const exported = newPerson()
        const d = deps({ inventory: withPolicy({ holdDays: 0 }) })
        const erasure = await requestErasure(d, {
            tenantId: harbor,
            orgId: orgs['steward']!,
            actor: OPERATOR,
            by: 'operator',
            subjectUserId: erased,
            now: T0,
        })
        const { request } = await ask(exported, 'self', d)
        const outcomes = new Map<string, string>()
        const result = await runDuePersonalDataRequests(
            port,
            T0,
            async (tenantId, requestId) => {
                const run = await runPersonalDataRequest(port, tenantId, requestId, d, T0)
                outcomes.set(requestId, run.outcome)
                return run.outcome === 'failed' ? 'failed' : 'ran'
            },
            undefined,
            ['erase', 'export'],
        )
        expect(outcomes.get(erasure.request.id)).toBe('settling')
        expect(outcomes.get(request.id)).toBe('done')
        expect(result.failed).toBe(0)
    })
})

/** An erasure of the person by an operator, with no hold: due at once. */
async function eraseNow(person: string, d: PersonalDataDeps) {
    const { request } = await requestErasure(d, {
        tenantId: harbor,
        orgId: orgs['steward']!,
        actor: OPERATOR,
        by: 'operator',
        subjectUserId: person,
        now: T0,
    })
    return request.id
}

describe('no copy outlives its export', () => {
    const zero = withPolicy({ holdDays: 0 })

    it('a run cut off after its put leaves no copy once the person is erased (R1)', async () => {
        const person = newPerson()
        const { request } = await ask(person)
        // The run is killed (the server's limit) right after its put: the object is stored, the put never returns.
        const killed: StoragePort = {
            ...store.storage,
            put: async (key, body, contentType) => {
                await store.storage.put(key, body, contentType)
                await new Promise(() => {})
            },
        }
        void runPersonalDataRequest(port, harbor, request.id, deps({ storage: killed }), T0)
        await until(() => copiesOf(request.id).length > 0)

        const d = deps({ inventory: zero })
        const erasure = await eraseNow(person, d)
        expect(await runPersonalDataRequest(port, harbor, erasure, d, at(10 * 60_000))).toEqual({
            outcome: 'settling',
        })
        expect(await runPersonalDataRequest(port, harbor, erasure, d, at(30 * 60_000))).toEqual({ outcome: 'done' })
        expect(copiesOf(request.id)).toEqual([])
        expect((await getPersonalDataRequest(port, harbor, request.id))?.state).toBe('cancelled')
    })

    it('of two overlapping runs, the winner keeps its copy and the loser stores none (R2)', async () => {
        const person = newPerson()
        let calls = 0
        let releaseA!: () => void
        const gateA = new Promise<void>((resolve) => (releaseA = resolve))
        const inventory: AppPersonalData = {
            ...personalData,
            export: async () => {
                calls += 1
                if (calls === 1) await gateA
                return {}
            },
        }
        const { request } = await ask(person, 'self', deps({ inventory }))
        // Run A builds slowly, past its lease.
        const a = runPersonalDataRequest(port, harbor, request.id, deps({ inventory }), T0)
        await until(() => calls === 1)
        // Run B claims it after A's lease ran out, and is slow to finish its put.
        let releaseB!: () => void
        const gateB = new Promise<void>((resolve) => (releaseB = resolve))
        const slowPut: StoragePort = {
            ...store.storage,
            put: async (key, body, contentType) => {
                await store.storage.put(key, body, contentType)
                await gateB
            },
        }
        const b = runPersonalDataRequest(
            port,
            harbor,
            request.id,
            deps({ inventory, storage: slowPut }),
            at(2 * 60_000),
        )
        await until(() => copiesOf(request.id).length > 0)
        releaseA()
        const aOut = await a
        releaseB()
        const bOut = await b
        expect(aOut).toMatchObject({ outcome: 'skipped' })
        expect(bOut).toEqual({ outcome: 'done' })
        const row = await getPersonalDataRequest(port, harbor, request.id)
        expect(row?.state).toBe('done')
        expect(copiesOf(request.id)).toEqual([row!.artifactKey])
    })

    it('a cancel whose delete fails still cancels; the delete is retried until every copy is gone', async () => {
        const person = newPerson()
        const { request } = await ask(person)
        // A copy an earlier attempt stored: the row names it.
        const earlier = `personal-data/${harbor}/${request.id}/earlier.zip`
        await store.storage.put(earlier, new Uint8Array([1]), 'application/zip')
        await db
            .updateTable('personal_data_requests')
            .set({ artifact_key: earlier })
            .where('id', '=', request.id)
            .execute()
        await openErasure(person, 'running')
        store.failures.delete = 1
        expect(await runPersonalDataRequest(port, harbor, request.id, deps(), T0)).toEqual({
            outcome: 'failed',
            state: 'cancelled',
            code: 'export.delete',
        })
        const cancelled = await getPersonalDataRequest(port, harbor, request.id)
        expect(cancelled).toMatchObject({
            state: 'cancelled',
            subjectUserId: person,
            artifactKey: earlier,
            lastError: 'export.delete',
        })
        expect(store.objects.has(earlier)).toBe(true)
        expect((await auditRows(request.id)).at(-1)).toMatchObject({
            action: 'personal-data.export-cancelled',
            detail: { reason: 'erasure' },
        })
        // The drain finds it again, and the retry deletes the copy.
        const retry = new Date(Date.parse(cancelled!.nextRunAt!))
        const listed: string[] = []
        await runDuePersonalDataRequests(
            port,
            retry,
            async (_tenantId, requestId) => {
                listed.push(requestId)
                return 'ran'
            },
            undefined,
            ['export'],
        )
        expect(listed).toContain(request.id)
        // Deleted, but within the settle window: still due, and still naming the person.
        expect(await runPersonalDataRequest(port, harbor, request.id, deps(), retry)).toEqual({
            outcome: 'pending',
            state: 'cancelled',
        })
        expect(copiesOf(request.id)).toEqual([])
        const due = await getPersonalDataRequest(port, harbor, request.id)
        expect(due).toMatchObject({ state: 'cancelled', subjectUserId: person, lastError: null })
        const final = new Date(Math.max(Date.parse(due!.nextRunAt!), at(PERSONAL_DATA_EXPORT_SETTLE_MS).getTime()))
        expect(await runPersonalDataRequest(port, harbor, request.id, deps(), final)).toEqual({ outcome: 'deleted' })
        expect(await getPersonalDataRequest(port, harbor, request.id)).toMatchObject({
            state: 'cancelled',
            artifactKey: null,
            nextRunAt: null,
            subjectUserId: null,
        })
    })

    it('an erasure whose delete of a copy fails still drops the export, and its step fails to be retried', async () => {
        const { person, id, key } = await doneExport()
        const d = deps({ inventory: zero })
        const erasure = await eraseNow(person, d)
        store.failures.delete = 1
        expect(await runPersonalDataRequest(port, harbor, erasure, d, T0)).toEqual({
            outcome: 'failed',
            state: 'running',
            code: 'step-2.exports',
        })
        // Expired first, then the delete: the export still names the person, so the erasure's retry finds it again.
        const dropped = await getPersonalDataRequest(port, harbor, id)
        expect(dropped).toMatchObject({ state: 'expired', subjectUserId: person, artifactKey: key })
        expect(store.objects.has(key)).toBe(true)
        // The export's own cleanup deletes the copy (still within its settle window: due again); the erasure's retry
        // finds nothing stored and goes on.
        expect(await runPersonalDataRequest(port, harbor, id, d, new Date(Date.parse(dropped!.nextRunAt!)))).toEqual({
            outcome: 'pending',
            state: 'expired',
        })
        expect(copiesOf(id)).toEqual([])
        expect(await runPersonalDataRequest(port, harbor, erasure, d, at(60 * 60_000))).toEqual({
            outcome: 'settling',
        })
    })

    it('an erasure catches an export made done between its read and its write: the copy deleted, the export expired', async () => {
        const person = newPerson()
        const { request } = await ask(person)
        // Running elsewhere when the erasure reads it; done (a copy stored) by the time it writes.
        await db.updateTable('personal_data_requests').set({ state: 'running' }).where('id', '=', request.id).execute()
        const made = `personal-data/${harbor}/${request.id}/made.zip`
        let flipped = false
        const racing: StoragePort = {
            ...store.storage,
            list: async (prefix) => {
                const keys = await store.storage.list(prefix)
                if (!flipped && prefix.startsWith(`personal-data/${harbor}/${request.id}`)) {
                    flipped = true
                    await store.storage.put(made, new Uint8Array([1]), 'application/zip')
                    await db
                        .updateTable('personal_data_requests')
                        .set({ state: 'done', artifact_key: made, expires_at: at(PERSONAL_DATA_EXPORT_TTL_MS) })
                        .where('id', '=', request.id)
                        .execute()
                }
                return keys
            },
        }
        const d = deps({ inventory: zero, storage: racing })
        const erasure = await eraseNow(person, d)
        expect(await runPersonalDataRequest(port, harbor, erasure, d, T0)).toEqual({ outcome: 'settling' })
        // Read again once the prefix was found not empty: the done export expired and its copy deleted.
        expect((await getPersonalDataRequest(port, harbor, request.id))?.state).toBe('expired')
        expect(copiesOf(request.id)).toEqual([])
    })

    it('a copy made done just as an erasure started running is deleted, and the export expired', async () => {
        const person = newPerson()
        const { request } = await ask(person)
        // The erasure runs after the run's second check, just before its move to done.
        auditHook.before = async (action) => {
            if (action === 'personal-data.exported') await openErasure(person, 'running')
        }
        expect(await runPersonalDataRequest(port, harbor, request.id, deps(), T0)).toEqual({ outcome: 'expired' })
        expect(copiesOf(request.id)).toEqual([])
        // Just ended: due for its cleanup, still naming the person until that confirms the copy gone.
        expect(await getPersonalDataRequest(port, harbor, request.id)).toMatchObject({
            state: 'expired',
            subjectUserId: person,
            nextRunAt: at(60_000).toISOString(),
        })
        expect((await auditRows(request.id)).at(-1)).toMatchObject({ action: 'personal-data.export-expired' })
        expect(sent).toEqual([])
    })

    it('a copy made done just as an erasure opened in its hold is kept, and the person told', async () => {
        const person = newPerson()
        const { request } = await ask(person)
        auditHook.before = async (action) => {
            if (action === 'personal-data.exported') await openErasure(person, 'held')
        }
        expect(await runPersonalDataRequest(port, harbor, request.id, deps(), T0)).toEqual({ outcome: 'done' })
        expect(copiesOf(request.id)).toHaveLength(1)
        expect(await getPersonalDataRequest(port, harbor, request.id)).toMatchObject({ state: 'done' })
        expect(sent).toHaveLength(1)
    })
})

describe('an export that cannot finish in a tick ends', () => {
    it('counts every claim as an attempt, a run that is cut off too, and blocks the export at its sixth (export.timeout), deleting its copies', async () => {
        const person = newPerson()
        const { request } = await ask(person)
        let hooked = false
        const hangs: AppPersonalData = {
            ...personalData,
            export: () => {
                hooked = true
                return new Promise(() => {})
            },
        }
        void runPersonalDataRequest(port, harbor, request.id, deps({ inventory: hangs }), T0)
        await until(() => hooked)
        expect((await getPersonalDataRequest(port, harbor, request.id))?.attempts).toBe(1)

        // Five attempts made, and a copy one of them left.
        const left = `personal-data/${harbor}/${request.id}/left.zip`
        await store.storage.put(left, new Uint8Array([1]), 'application/zip')
        await db
            .updateTable('personal_data_requests')
            .set({ attempts: 5, artifact_key: left, next_run_at: at(60 * 60_000) })
            .where('id', '=', request.id)
            .execute()
        const late = at(60 * 60_000)
        expect(await runPersonalDataRequest(port, harbor, request.id, deps(), late)).toEqual({
            outcome: 'blocked',
            reason: 'export.timeout',
        })
        expect(await getPersonalDataRequest(port, harbor, request.id)).toMatchObject({
            state: 'blocked',
            lastError: 'export.timeout',
            artifactKey: null,
            nextRunAt: new Date(late.getTime() + 7 * 86_400_000).toISOString(),
        })
        expect(copiesOf(request.id)).toEqual([])
    })

    it('holds its claim the longer a longer server limit lets it run, from the tick or from the deployment (#951)', async () => {
        for (const [given, env, extra] of [
            [150_000, undefined, 150_000],
            [undefined, '120', 90_000],
            [undefined, undefined, 0],
        ] as const) {
            const person = newPerson()
            const { request } = await ask(person)
            let hooked = false
            const hangs: AppPersonalData = {
                ...personalData,
                export: () => {
                    hooked = true
                    return new Promise(() => {})
                },
            }
            if (env !== undefined) process.env['SERVER_TIMEOUT_SECONDS'] = env
            try {
                const d = { ...deps({ inventory: hangs }), ...(given !== undefined && { leaseExtraMs: given }) }
                void runPersonalDataRequest(port, harbor, request.id, d, T0)
                await until(() => hooked)
            } finally {
                delete process.env['SERVER_TIMEOUT_SECONDS']
            }
            expect(await getPersonalDataRequest(port, harbor, request.id), String(extra)).toMatchObject({
                state: 'running',
                attempts: 1,
                nextRunAt: at(60_000 + extra).toISOString(),
            })
        }
    })

    it('stops a build past its time budget before it stores anything: a failed attempt, export.timeout, backed off', async () => {
        const person = newPerson()
        const slow: AppPersonalData = {
            ...personalData,
            export: async () => {
                await new Promise((resolve) => setTimeout(resolve, 40))
                return {}
            },
        }
        const d = deps({ inventory: slow, exportBudgetMs: 10 })
        const { request } = await ask(person, 'self', d)
        expect(await runPersonalDataRequest(port, harbor, request.id, d, T0)).toEqual({
            outcome: 'failed',
            state: 'running',
            code: 'export.timeout',
        })
        const failed = await getPersonalDataRequest(port, harbor, request.id)
        expect(failed).toMatchObject({ state: 'running', attempts: 1, lastError: 'export.timeout' })
        expect(Date.parse(failed!.nextRunAt!)).toBeGreaterThan(T0.getTime())
        expect(copiesOf(request.id)).toEqual([])
        // Within its budget it makes the copy.
        expect(
            await runPersonalDataRequest(
                port,
                harbor,
                request.id,
                deps({ inventory: slow }),
                new Date(Date.parse(failed!.nextRunAt!)),
            ),
        ).toEqual({ outcome: 'done' })
    })
})

describe("an export's copies are confirmed gone before its row forgets the person", () => {
    const zero = withPolicy({ holdDays: 0 })
    const SETTLE = 30 * 60_000
    const actions = async (requestId: string) => (await auditRows(requestId)).map((row) => row.action)
    const nextRun = async (requestId: string) =>
        new Date(Date.parse((await getPersonalDataRequest(port, harbor, requestId))!.nextRunAt!))

    it("a put that lands after an erasure ended the export is deleted by the export's cleanup run, and the subject is forgotten only after (F1)", async () => {
        const person = newPerson()
        const { request } = await ask(person)
        // The run's put is in flight (a slow upload) when the erasure runs; it lands after, and the run is then cut off.
        let putCalled = false
        let release!: () => void
        const gate = new Promise<void>((resolve) => (release = resolve))
        const slow: StoragePort = {
            ...store.storage,
            put: async (key, body, contentType) => {
                putCalled = true
                await gate
                await store.storage.put(key, body, contentType)
                await new Promise(() => {})
            },
        }
        void runPersonalDataRequest(port, harbor, request.id, deps({ storage: slow }), T0)
        await until(() => putCalled)

        // The erasure's first pass stops at step 3 (the provider is down), so its step 5 has not forgotten anyone yet.
        let providerDown = true
        // A member of every team, so step 3 asks the provider to remove them.
        auth.auth.memberOrgs = async (_tenantSlug, _userId, orgSlugs) => [...orgSlugs]
        auth.auth.removeFromOrgs = async () => {
            if (providerDown) throw new Error('provider down')
            return 0
        }
        const d = deps({ inventory: zero })
        const erasure = await eraseNow(person, d)
        expect(await runPersonalDataRequest(port, harbor, erasure, d, at(1000))).toEqual({
            outcome: 'failed',
            state: 'running',
            code: 'step-3.auth',
        })
        // Step 2 cancelled the export, recorded it as the erasure's own move, and left it due for its cleanup run.
        expect(await getPersonalDataRequest(port, harbor, request.id)).toMatchObject({
            state: 'cancelled',
            subjectUserId: person,
            nextRunAt: at(1000 + 60_000).toISOString(),
        })
        expect((await auditRows(request.id)).at(-1)).toMatchObject({
            action: 'personal-data.export-cancelled',
            actor_user_id: 'fixture-steward',
            detail: { reason: 'erasure' },
        })

        release()
        await until(() => copiesOf(request.id).length > 0)
        // The cleanup run, a minute on, deletes it; still within the settle window, it stays due and keeps the subject.
        expect(await runPersonalDataRequest(port, harbor, request.id, d, at(1000 + 60_000))).toEqual({
            outcome: 'pending',
            state: 'cancelled',
        })
        expect(copiesOf(request.id)).toEqual([])
        expect(await getPersonalDataRequest(port, harbor, request.id)).toMatchObject({
            state: 'cancelled',
            subjectUserId: person,
        })

        // Past the window, with nothing under its prefix: the final write.
        const final = new Date(Math.max((await nextRun(request.id)).getTime(), at(1000 + SETTLE).getTime()))
        expect(await runPersonalDataRequest(port, harbor, request.id, d, final)).toEqual({ outcome: 'deleted' })
        expect(await getPersonalDataRequest(port, harbor, request.id)).toMatchObject({
            state: 'cancelled',
            artifactKey: null,
            nextRunAt: null,
            subjectUserId: null,
            subjectEmails: null,
        })
        expect(copiesOf(request.id)).toEqual([])

        // The erasure goes on once the provider is back.
        providerDown = false
        expect(await runPersonalDataRequest(port, harbor, erasure, d, at(60 * 60_000))).toEqual({
            outcome: 'settling',
        })
    })

    it('an erasure does not pass step 2 while deletes fail and a copy is stored; once they work, it goes on and the copy is gone (F2)', async () => {
        const { person, id, key } = await doneExport()
        const d = deps({ inventory: zero })
        const erasure = await eraseNow(person, d)
        store.failures.delete = 1_000
        for (const minutes of [0, 10, 60, 200, 600]) {
            expect(await runPersonalDataRequest(port, harbor, erasure, d, at(minutes * 60_000)), `${minutes}m`).toEqual(
                { outcome: 'failed', state: 'running', code: 'step-2.exports' },
            )
        }
        expect((await getPersonalDataRequest(port, harbor, erasure))?.state).toBe('running')
        expect(await actions(erasure)).not.toContain('personal-data.erased')
        expect(store.objects.has(key)).toBe(true)
        // The export was expired (the move first), once, as the erasure's own move; it still names the person.
        expect(await getPersonalDataRequest(port, harbor, id)).toMatchObject({
            state: 'expired',
            subjectUserId: person,
        })
        expect((await actions(id)).filter((action) => action === 'personal-data.export-expired')).toHaveLength(1)

        store.failures.delete = 0
        const back = await nextRun(erasure)
        expect(await runPersonalDataRequest(port, harbor, erasure, d, back)).toEqual({ outcome: 'settling' })
        expect(copiesOf(id)).toEqual([])
        expect(await runPersonalDataRequest(port, harbor, erasure, d, new Date(back.getTime() + 15 * 60_000))).toEqual({
            outcome: 'done',
        })
    })

    it("an export ended by its own run with a failed delete, before an erasure opens: the erasure's step 2 sees it and does not pass until the copy is gone", async () => {
        const { person, id, key } = await doneExport()
        store.failures.delete = 1
        const late = at(PERSONAL_DATA_EXPORT_TTL_MS)
        expect(await runPersonalDataRequest(port, harbor, id, deps(), late)).toEqual({
            outcome: 'failed',
            state: 'expired',
            code: 'export.delete',
        })
        expect(await getPersonalDataRequest(port, harbor, id)).toMatchObject({
            state: 'expired',
            subjectUserId: person,
            artifactKey: key,
        })
        expect(store.objects.has(key)).toBe(true)

        const d = deps({ inventory: zero })
        const erasure = await eraseNow(person, d)
        store.failures.delete = 1_000
        expect(await runPersonalDataRequest(port, harbor, erasure, d, late)).toEqual({
            outcome: 'failed',
            state: 'running',
            code: 'step-2.exports',
        })
        expect(store.objects.has(key)).toBe(true)
        store.failures.delete = 0
        expect(await runPersonalDataRequest(port, harbor, erasure, d, await nextRun(erasure))).toEqual({
            outcome: 'settling',
        })
        expect(copiesOf(id)).toEqual([])
    })

    it('the cleanup run records a missing end event, and makes its final write only after the settle window, with nothing left under the prefix', async () => {
        const person = newPerson()
        const { request } = await ask(person)
        const prefix = `personal-data/${harbor}/${request.id}/`
        await openErasure(person, 'running')
        // An end made before safeinsights/sssb#683, whose event failed after the move: cancelled, with no event. No run
        // makes one now (the next test), so the row is written as such a version left it.
        await transitionPersonalDataRequest(port, harbor, request.id, {
            from: 'requested',
            to: 'cancelled',
            fields: { nextRunAt: T0 },
            completedAt: T0,
        })
        expect(await actions(request.id)).not.toContain('personal-data.export-cancelled')
        expect(await getPersonalDataRequest(port, harbor, request.id)).toMatchObject({
            state: 'cancelled',
            subjectUserId: person,
        })

        // A put of a run cut off earlier lands under the prefix.
        await store.storage.put(`${prefix}late.zip`, new Uint8Array([1]), 'application/zip')
        // Within the window: the copy deleted, the missing event recorded (once), still due, the subject kept.
        expect(await runPersonalDataRequest(port, harbor, request.id, deps(), await nextRun(request.id))).toEqual({
            outcome: 'pending',
            state: 'cancelled',
        })
        expect(copiesOf(request.id)).toEqual([])
        expect((await actions(request.id)).filter((a) => a === 'personal-data.export-cancelled')).toHaveLength(1)
        expect(await getPersonalDataRequest(port, harbor, request.id)).toMatchObject({ subjectUserId: person })

        // Past the window, but another put lands between the delete and the listing: not final.
        let lists = 0
        const racing: StoragePort = {
            ...store.storage,
            list: async (p) => {
                lists += 1
                if (lists === 2) await store.storage.put(`${prefix}later.zip`, new Uint8Array([1]), 'application/zip')
                return store.storage.list(p)
            },
        }
        const pastWindow = new Date(Math.max((await nextRun(request.id)).getTime(), at(SETTLE).getTime()))
        expect(await runPersonalDataRequest(port, harbor, request.id, deps({ storage: racing }), pastWindow)).toEqual({
            outcome: 'pending',
            state: 'cancelled',
        })
        expect(copiesOf(request.id)).toEqual([`${prefix}later.zip`])
        expect(await getPersonalDataRequest(port, harbor, request.id)).toMatchObject({ subjectUserId: person })

        // The next run finds the prefix empty after its delete: the final write.
        expect(await runPersonalDataRequest(port, harbor, request.id, deps(), await nextRun(request.id))).toEqual({
            outcome: 'deleted',
        })
        expect(copiesOf(request.id)).toEqual([])
        expect(await getPersonalDataRequest(port, harbor, request.id)).toMatchObject({
            state: 'cancelled',
            artifactKey: null,
            nextRunAt: null,
            subjectUserId: null,
            subjectEmails: null,
        })
        expect((await actions(request.id)).filter((a) => a === 'personal-data.export-cancelled')).toHaveLength(1)
        expect(PERSONAL_DATA_EXPORT_SETTLE_MS).toBe(SETTLE)
    })

    it('tells the person their copy is ready when the check for an erasure after `done` throws (F4)', async () => {
        const person = newPerson()
        const { request } = await ask(person)
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        // The next check for an erasure, the one after the move to done, fails.
        auditHook.before = async (action) => {
            if (action === 'personal-data.exported') checkFault.failNext = true
        }
        try {
            expect(await runPersonalDataRequest(port, harbor, request.id, deps(), T0)).toEqual({ outcome: 'done' })
        } finally {
            warn.mockRestore()
        }
        expect(checkFault.failNext).toBe(false)
        expect((await getPersonalDataRequest(port, harbor, request.id))?.state).toBe('done')
        expect(sent).toHaveLength(1)
        const notices = await db
            .selectFrom('notifications')
            .select('payload')
            .where('kind', '=', 'personal-data.export-ready')
            .where('recipient_user_id', '=', person)
            .execute()
        expect(notices).toHaveLength(1)
    })
})

describe('no copy is handed out, or kept done, while an erasure of the person is erasing (safeinsights/sssb#388)', () => {
    it('lets the person download their copy while an erasure of them is only held, and keeps it done', async () => {
        const { person, id, key } = await doneExport()
        await openErasure(person, 'held')
        await expect(
            downloadExport(deps(), { tenantId: harbor, requestId: id, actor: self(person), now: at(60_000) }),
        ).resolves.toMatchObject({ url: expect.any(String) })
        expect(await runPersonalDataRequest(port, harbor, id, deps(), at(60_000))).toMatchObject({ outcome: 'skipped' })
        expect(store.objects.has(key)).toBe(true)
        expect((await getPersonalDataRequest(port, harbor, id))?.state).toBe('done')
    })

    it('refuses the person a download while an erasure of them is running, with the same NotFoundError', async () => {
        const { person, id } = await doneExport()
        const refusedAnyway = await downloadExport(deps(), {
            tenantId: harbor,
            requestId: id,
            actor: OPERATOR,
            now: at(60_000),
        }).then(
            () => null,
            (e: unknown) => e as Error,
        )
        await openErasure(person, 'running')
        const error = await downloadExport(deps(), {
            tenantId: harbor,
            requestId: id,
            actor: self(person),
            now: at(60_000),
        }).then(
            () => null,
            (e: unknown) => e as Error,
        )
        expect(error).toBeInstanceOf(NotFoundError)
        expect(error?.message).toBe(refusedAnyway?.message)
        expect(store.signed).toEqual([])
        expect((await auditRows(id)).map((row) => row.action)).not.toContain('personal-data.export-downloaded')
    })

    it('makes the copy of an export asked for before an erasure, during its hold, and the person may download it; once the erasure runs, the next export run expires it', async () => {
        const person = newPerson()
        const { request } = await ask(person)
        await openErasure(person, 'held')
        expect(await runPersonalDataRequest(port, harbor, request.id, deps(), T0)).toEqual({ outcome: 'done' })
        const [copy] = copiesOf(request.id)
        expect(copy).toBeDefined()
        await expect(
            downloadExport(deps(), { tenantId: harbor, requestId: request.id, actor: self(person), now: at(60_000) }),
        ).resolves.toMatchObject({ url: expect.any(String) })

        // The hold is over and the erasure runs: the copy is handed out no more, and the export's next run expires it.
        await db
            .updateTable('personal_data_requests')
            .set({ state: 'running' })
            .where('kind', '=', 'erase')
            .where('subject_user_id', '=', person)
            .execute()
        await expect(
            downloadExport(deps(), { tenantId: harbor, requestId: request.id, actor: self(person), now: at(120_000) }),
        ).rejects.toBeInstanceOf(NotFoundError)
        expect(await runPersonalDataRequest(port, harbor, request.id, deps(), at(120_000))).toEqual({
            outcome: 'expired',
        })
        expect(copiesOf(request.id)).toEqual([])
    })

    it("makes the copy of an export asked for before an erasure, during its hold; the erasure's step 2 deletes it when it runs", async () => {
        const person = newPerson()
        const held = deps({ inventory: withPolicy({ holdDays: 1 }) })
        const { request } = await ask(person, 'self', held)
        const erasure = await eraseNow(person, held)
        expect(await getPersonalDataRequest(port, harbor, erasure)).toMatchObject({ state: 'held' })
        expect(await runPersonalDataRequest(port, harbor, request.id, held, at(60_000))).toEqual({ outcome: 'done' })
        expect(copiesOf(request.id)).toHaveLength(1)

        // The hold is over: the erasure's first pass ends the export and deletes its copy.
        expect(await runPersonalDataRequest(port, harbor, erasure, held, at(86_400_000))).toEqual({
            outcome: 'settling',
        })
        expect(copiesOf(request.id)).toEqual([])
        expect((await getPersonalDataRequest(port, harbor, request.id))?.state).toBe('expired')
    })

    it('backs off an early expiry whose move failed, as any failure, rather than trying it again every tick (F4)', async () => {
        const { person, id, key } = await doneExport()
        await openErasure(person, 'running')
        // What a run whose move to `expired` threw leaves: still done, `last_error` its step, due at its backoff.
        const backoff = at(10 * 60_000)
        await db
            .updateTable('personal_data_requests')
            .set({ last_error: 'export.expire', next_run_at: backoff })
            .where('id', '=', id)
            .execute()
        expect(await runPersonalDataRequest(port, harbor, id, deps(), at(60_000))).toEqual({
            outcome: 'skipped',
            state: 'done',
        })
        expect(await getPersonalDataRequest(port, harbor, id)).toMatchObject({
            state: 'done',
            nextRunAt: backoff.toISOString(),
        })
        expect(store.objects.has(key)).toBe(true)
        // At its backoff it runs, and expires.
        expect(await runPersonalDataRequest(port, harbor, id, deps(), backoff)).toEqual({ outcome: 'expired' })
        expect(store.objects.has(key)).toBe(false)
    })

    it('expires a done export at its next run, its copy deleted, when an erasure of the person is running, before its 7 days are up', async () => {
        const { person, id, key } = await doneExport()
        await openErasure(person, 'running')
        expect(await runPersonalDataRequest(port, harbor, id, deps(), at(60_000))).toEqual({ outcome: 'expired' })
        expect(store.objects.has(key)).toBe(false)
        expect(copiesOf(id)).toEqual([])
        expect(await getPersonalDataRequest(port, harbor, id)).toMatchObject({
            state: 'expired',
            subjectUserId: person,
        })
        expect((await auditRows(id)).at(-1)).toMatchObject({ action: 'personal-data.export-expired' })
        // Without an open erasure a done export waits for its time (the expiry tests above).
    })
})

describe("an export run's time to make its copy is bounded by the tick's deadline (safeinsights/sssb#388)", () => {
    // The tick's start on the wall clock, and its deadline for making a copy: 27 seconds on (../db/drain-budget.ts).
    const TICK = 1_800_000_000_000
    const DEADLINE = TICK + 27_000

    /**
     * A run of a fresh person's export that starts `startsAt` milliseconds into the tick, whose export hook takes
     * `takes` milliseconds of the wall clock (`Date.now`, moved by the hook rather than waited for).
     */
    async function runStartingAt(startsAt: number, takes: number, exportMinBudgetMs?: number) {
        const person = newPerson()
        const { request } = await ask(person)
        let wall = TICK + startsAt
        const hook: AppPersonalData = {
            ...personalData,
            export: async () => {
                wall += takes
                return {}
            },
        }
        const now = vi.spyOn(Date, 'now').mockImplementation(() => wall)
        try {
            const outcome = await runPersonalDataRequest(
                port,
                harbor,
                request.id,
                deps({
                    inventory: hook,
                    exportDeadline: DEADLINE,
                    ...(exportMinBudgetMs !== undefined && { exportMinBudgetMs }),
                }),
                T0,
            )
            return { id: request.id, outcome }
        } finally {
            now.mockRestore()
        }
    }

    const timedOut = { outcome: 'failed', state: 'running', code: 'export.timeout' }

    it('gives a run early in the tick its whole budget, 10 seconds', async () => {
        expect((await runStartingAt(1_000, 9_900)).outcome).toEqual({ outcome: 'done' })
        expect((await runStartingAt(1_000, 10_100)).outcome).toEqual(timedOut)
    })

    it('gives a run that starts at 21 seconds what is left until the deadline, 6 seconds', async () => {
        expect((await runStartingAt(21_000, 5_900)).outcome).toEqual({ outcome: 'done' })
        expect((await runStartingAt(21_000, 6_100)).outcome).toEqual(timedOut)
    })

    it('does not start a build with under a second left: the export stays due, unclaimed, no attempt spent', async () => {
        const { id, outcome } = await runStartingAt(26_500, 0)
        expect(outcome).toEqual({ outcome: 'skipped', state: 'requested', reason: 'export.deadline' })
        expect(await getPersonalDataRequest(port, harbor, id)).toMatchObject({
            state: 'requested',
            attempts: 0,
            nextRunAt: T0.toISOString(),
        })
        expect(copiesOf(id)).toEqual([])
        expect(sent).toEqual([])
    })

    it('given a least time to start with (`exportMinBudgetMs`, which the tick passes as 6 s where its windows moved), claims no copy with less (safeinsights/sssb#471)', async () => {
        // 5 seconds left: a copy a second-floor run would start, and this one does not.
        const { id, outcome } = await runStartingAt(22_000, 0, 6_000)
        expect(outcome).toEqual({ outcome: 'skipped', state: 'requested', reason: 'export.deadline' })
        expect(await getPersonalDataRequest(port, harbor, id)).toMatchObject({ state: 'requested', attempts: 0 })
        expect(copiesOf(id)).toEqual([])
        // At 21 seconds, 6 left: the copy is made as in any tick, in what is left.
        expect((await runStartingAt(21_000, 5_900, 6_000)).outcome).toEqual({ outcome: 'done' })
    })

    it('keeps making the runs that make no copy with less left: a done export past its 7 days is expired (safeinsights/sssb#471)', async () => {
        const { id } = await doneExport()
        const late = deps({ exportDeadline: Date.now() + 2_000, exportMinBudgetMs: 6_000 })
        expect(await runPersonalDataRequest(port, harbor, id, late, at(PERSONAL_DATA_EXPORT_TTL_MS))).toEqual({
            outcome: 'expired',
        })
    })

    it('refuses an `exportMinBudgetMs` that is not a number of milliseconds, before claiming anything', async () => {
        for (const bad of [Number.NaN, -1, Number.POSITIVE_INFINITY]) {
            await expect(runStartingAt(1_000, 0, bad)).rejects.toThrow(/exportMinBudgetMs/)
        }
    })
})

// Each end of an export commits with its event (safeinsights/sssb#683): an event that fails once leaves neither the move
// nor the event, and a later run makes both, recorded as the one that made the move.
describe('an export ends with its event, or not at all', () => {
    const zero = withPolicy({ holdDays: 0 })
    const ended = async (requestId: string) =>
        (await auditRows(requestId)).filter(
            (row) => row.action === 'personal-data.export-cancelled' || row.action === 'personal-data.export-expired',
        )
    const failOnce = (action: string) => {
        let down = true
        auditHook.before = async (written) => {
            if (written === action && down) {
                down = false
                throw new Error('audit down')
            }
        }
    }
    const nextRunOf = async (requestId: string) =>
        new Date(Date.parse((await getPersonalDataRequest(port, harbor, requestId))!.nextRunAt!))

    it("the run's cancel", async () => {
        const person = newPerson()
        const { request } = await ask(person)
        await openErasure(person, 'running')
        failOnce('personal-data.export-cancelled')
        expect(await runPersonalDataRequest(port, harbor, request.id, deps(), T0)).toMatchObject({ outcome: 'failed' })
        expect((await getPersonalDataRequest(port, harbor, request.id))?.state).toBe('requested')
        expect(await ended(request.id)).toEqual([])
        expect(await runPersonalDataRequest(port, harbor, request.id, deps(), await nextRunOf(request.id))).toEqual({
            outcome: 'cancelled',
            reason: 'erasure',
        })
        expect(await ended(request.id)).toMatchObject([
            { action: 'personal-data.export-cancelled', detail: { reason: 'erasure' } },
        ])
    })

    it("the run's expiry of a copy whose 7 days are up", async () => {
        const { id, key } = await doneExport()
        failOnce('personal-data.export-expired')
        const due = at(PERSONAL_DATA_EXPORT_TTL_MS)
        expect(await runPersonalDataRequest(port, harbor, id, deps(), due)).toMatchObject({ outcome: 'failed' })
        expect((await getPersonalDataRequest(port, harbor, id))?.state).toBe('done')
        expect(store.objects.has(key)).toBe(true)
        expect(await ended(id)).toEqual([])
        expect(await runPersonalDataRequest(port, harbor, id, deps(), await nextRunOf(id))).toEqual({
            outcome: 'expired',
        })
        expect(store.objects.has(key)).toBe(false)
        expect((await ended(id)).map((row) => row.action)).toEqual(['personal-data.export-expired'])
    })

    it("the run's expiry of a copy made done just as an erasure started running", async () => {
        const person = newPerson()
        const { request } = await ask(person)
        auditHook.before = async (action) => {
            if (action === 'personal-data.exported') await openErasure(person, 'running')
        }
        const hook = auditHook.before
        let down = true
        auditHook.before = async (action) => {
            await hook(action)
            if (action === 'personal-data.export-expired' && down) {
                down = false
                throw new Error('audit down')
            }
        }
        expect(await runPersonalDataRequest(port, harbor, request.id, deps(), T0)).toMatchObject({ outcome: 'failed' })
        const left = await getPersonalDataRequest(port, harbor, request.id)
        // Backed off as a failure, not left done until its 7 days are up (the Fable review).
        expect(left).toMatchObject({ state: 'done' })
        expect(left?.lastError).not.toBeNull()
        expect(Date.parse(left!.nextRunAt!)).toBeLessThan(Date.parse(left!.expiresAt!))
        expect(await ended(request.id)).toEqual([])
        expect(
            await runPersonalDataRequest(port, harbor, request.id, deps(), await nextRunOf(request.id)),
        ).toMatchObject({ outcome: 'expired' })
        expect(copiesOf(request.id)).toEqual([])
        expect((await ended(request.id)).map((row) => row.action)).toEqual(['personal-data.export-expired'])
        expect(sent).toEqual([])
    })

    it("an erasure's drop stops at once when the database is unavailable, rather than ask it again for every export", async () => {
        const first = await doneExport()
        const d = deps({ inventory: zero })
        const second = await ask(first.person)
        const erasure = await eraseNow(first.person, d)
        let moves = 0
        auditHook.before = async (action) => {
            if (action === 'personal-data.export-expired' || action === 'personal-data.export-cancelled') {
                moves += 1
                throw new DatabaseUnavailableError('timed-out', 'fixture: statement timed out')
            }
        }
        await expect(runPersonalDataRequest(port, harbor, erasure, d, T0)).rejects.toBeInstanceOf(
            DatabaseUnavailableError,
        )
        expect(moves).toBe(1)
        expect((await getPersonalDataRequest(port, harbor, first.id))?.state).toBe('done')
        expect((await getPersonalDataRequest(port, harbor, second.request.id))?.state).toBe('requested')
    })

    // The case the issue reproduced: the cleanup run used to write the missing event as the person who asked for the
    // copy, so an operator's erasure read as the person cancelling their own export.
    it("an erasure's drop of the person's exports, recorded as the erasure's", async () => {
        const { person, id, key } = await doneExport()
        const d = deps({ inventory: zero })
        const erasure = await eraseNow(person, d)
        failOnce('personal-data.export-expired')
        expect(await runPersonalDataRequest(port, harbor, erasure, d, T0)).toEqual({
            outcome: 'failed',
            state: 'running',
            code: 'step-2.exports',
        })
        expect((await getPersonalDataRequest(port, harbor, id))?.state).toBe('done')
        expect(store.objects.has(key)).toBe(true)
        expect(await ended(id)).toEqual([])
        expect(await runPersonalDataRequest(port, harbor, erasure, d, at(60 * 60_000))).toEqual({
            outcome: 'settling',
        })
        expect(await ended(id)).toMatchObject([
            { action: 'personal-data.export-expired', actor_user_id: OPERATOR.userId },
        ])
        expect(store.objects.has(key)).toBe(false)
    })
})
