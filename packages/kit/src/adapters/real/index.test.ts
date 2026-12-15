import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeTestTmpDir } from '../../testing/tmp-dir'
import { AUTH_ORG_SOURCE_CHOICES, AUTH_SECOND_FACTOR_CHOICES, AUTH_TENANCY_CHOICES } from '../auth-tenancy'
import { DATABASE_TRANSPORTS } from './database-transport'
import { OPTIONAL_PORTS } from './optional-ports'

/**
 * The RDS Data API transport is OPT-IN (ADR-0002, addendum 2026-11-16): a `pg` deployment must never load
 * its SDK, so the transport sits behind a dynamic import in createRealPorts. These tests watch the module
 * loads themselves — a counter in each mock factory, which runs only when the module is actually imported —
 * rather than trusting the import statement to say so. The data-api case proves the counters can move: it
 * must see both modules load.
 *
 * The other real adapters are stubbed: they are not what is being tested, and constructing them would
 * reach for vendor SDKs this test has no reason to load. `./db` is the real one (a pg Pool connects
 * lazily, so building it is offline).
 */
const loaded = vi.hoisted(() => ({
    rdsDataSdk: 0,
    dataApiTransport: 0,
    llm: 0,
    email: 0,
    codebuild: 0,
    inProcess: 0,
    storage: 0,
}))

/**
 * A test's stand-in for a database transport module, set in the test and read by the one `doMock` each path gets in
 * `beforeEach`. Never a second `doMock` of a path in the test: Vitest applies the queued mocks of one kind together
 * (`Promise.all`, in its module mocker's `resolveMocks`), so two mocks of one path land in either order.
 */
const transportOverride = vi.hoisted(() => ({ db: null as object | null, dataApi: null as object | null }))

vi.mock('./auth', () => ({ realAuth: { kind: 'clerk' }, clerkIdentitySource: {} }))
vi.mock('./analytics', () => ({ createRealAnalytics: () => ({ kind: 'posthog' }) }))

const COMMON_ENV = {
    NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: 'pk',
    CLERK_SECRET_KEY: 'sk',
    STORAGE_BUCKET: 'bucket',
    AWS_REGION: 'us-east-1',
    JOBS_CODEBUILD_PROJECT: 'jobs',
    WEBHOOK_SECRET: 'secret',
    ANTHROPIC_API_KEY: 'key',
    MAILGUN_DOMAIN: 'mg.example.com',
    MAILGUN_API_KEY: 'key',
    EMAIL_FROM: 'app@example.com',
    MAILGUN_WEBHOOK_SIGNING_KEY: 'key',
    ERASURE_LOG_KEY: 'k'.repeat(32),
}
const DATA_API_ENV = {
    DATABASE_CLUSTER_ARN: 'arn:aws:rds:us-east-1:000000000000:cluster:c',
    DATABASE_SECRET_ARN: 'arn:aws:secretsmanager:us-east-1:000000000000:secret:s',
    DATABASE_NAME: 'app',
}

/** What the registry hands createRealPorts: an in-process runner that says what it was built with. */
const failLostJob = async () => true
const HOOKS = {
    inProcessJobs: async (ports: object) => ({ start: async () => {}, kind: 'in-process', ports }),
    failLostJob,
}
/** The arguments the CodeBuild runner was built with, the last time it was. */
const codebuildArgs = vi.hoisted(() => ({ last: [] as unknown[] }))

function stubEnv(env: Record<string, string | undefined>): void {
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value)
}

beforeEach(() => {
    vi.resetModules()
    transportOverride.db = null
    transportOverride.dataApi = null
    // The real `./db` unless a test sets its stand-in.
    vi.doMock('./db', async (importOriginal) => transportOverride.db ?? importOriginal())
    for (const name of Object.keys(loaded) as (keyof typeof loaded)[]) loaded[name] = 0
    // Registered per test, not hoisted: a hoisted factory is cached across resetModules, so it would
    // count only the FIRST load in this file and every later "never loads" would pass vacuously.
    vi.doMock('@aws-sdk/client-rds-data', async (importOriginal) => {
        loaded.rdsDataSdk += 1
        return importOriginal()
    })
    vi.doMock('./db-data-api', async (importOriginal) => {
        loaded.dataApiTransport += 1
        return transportOverride.dataApi ?? importOriginal()
    })
    // The optional ports' adapters, stubbed (their SDKs are not what is tested here), each counting its own loads.
    vi.doMock('./llm', () => {
        loaded.llm += 1
        return { createRealLlm: () => ({ kind: 'anthropic' }) }
    })
    vi.doMock('./email', () => {
        loaded.email += 1
        return { createRealEmail: () => ({ kind: 'mailgun' }) }
    })
    vi.doMock('./jobs', () => {
        loaded.codebuild += 1
        return {
            createRealJobs: (...args: unknown[]) => {
                codebuildArgs.last = args
                return { kind: 'codebuild' }
            },
        }
    })
    vi.doMock('./storage', () => {
        loaded.storage += 1
        return {
            createRealStorage: () => ({ kind: 's3' }),
            createCompatibleStorage: (settings: object) => ({ kind: 's3-compatible', settings }),
        }
    })
    // The registry builds the in-process runner; this module must never load it (a counter that stays 0).
    vi.doMock('./jobs-in-process', () => {
        loaded.inProcess += 1
        return { createInProcessJobs: () => ({}) }
    })
    stubEnv({ ...COMMON_ENV, DATABASE_TRANSPORT: undefined, DATABASE_URL: undefined })
    stubEnv({ DATABASE_SSL_MODE: undefined, DATABASE_SSL_ROOT_CERT: undefined, NODE_PG_FORCE_NATIVE: undefined })
    stubEnv(Object.fromEntries(Object.keys(DATA_API_ENV).map((name) => [name, undefined])))
    stubEnv(Object.fromEntries(Object.values(OPTIONAL_PORTS).map(({ variable }) => [variable, undefined])))
    stubEnv({ ERASURE_LOG_KEY_SECRET_ARN: undefined, JOB_COMPLETION_TOKEN: undefined })
    stubEnv({
        AUTH_TENANCY: undefined,
        AUTH_TENANT_SLUG: undefined,
        AUTH_ORG_SOURCE: undefined,
        AUTH_HOME_ORG_SLUG: undefined,
        AUTH_DEFAULT_ROLE: undefined,
        AUTH_TENANT_METADATA_KEY: undefined,
        CLERK_AUTHORIZED_PARTIES: undefined,
        PUBLIC_ORIGIN: undefined,
        SSSB_EDGE: undefined,
        PERSONAL_DATA_EXPORT_MAX_BYTES: undefined,
    })
})

afterEach(() => {
    vi.unstubAllEnvs()
})

describe('the database transport is chosen by DATABASE_TRANSPORT, and the Data API is opt-in', () => {
    it.each([
        ['unset', undefined],
        ['pg', 'pg'],
    ])('a pg deployment (DATABASE_TRANSPORT %s) never loads the RDS Data SDK', async (_label, transport) => {
        stubEnv({ DATABASE_TRANSPORT: transport, DATABASE_URL: 'postgres://u:p@localhost:5432/app' })
        const { createRealPorts } = await import('./index')
        const ports = await createRealPorts(HOOKS)
        expect(loaded).toMatchObject({ rdsDataSdk: 0, dataApiTransport: 0 })
        await ports.db.getDb().destroy()
    })

    it('DATABASE_TRANSPORT=data-api loads it, and needs no DATABASE_URL', async () => {
        stubEnv({ DATABASE_TRANSPORT: 'data-api', ...DATA_API_ENV })
        const { createRealPorts } = await import('./index')
        const ports = await createRealPorts(HOOKS)
        expect(loaded.dataApiTransport).toBe(1)
        expect(loaded.rdsDataSdk).toBeGreaterThan(0)
        expect(typeof ports.db.withTenant).toBe('function')
    })

    it('DATABASE_RESUME_BUDGET_MS reaches the Data API transport, and a malformed one fails at boot', async () => {
        const createRealDataApiDb = vi.fn().mockReturnValue({})
        transportOverride.dataApi = { createRealDataApiDb }
        stubEnv({ DATABASE_TRANSPORT: 'data-api', ...DATA_API_ENV, DATABASE_RESUME_BUDGET_MS: '9000' })
        const { assertRealEnv, createRealPorts } = await import('./index')
        await createRealPorts(HOOKS)
        expect(createRealDataApiDb).toHaveBeenLastCalledWith(expect.objectContaining({ resumeBudgetMs: 9000 }))
        for (const unset of [undefined, '']) {
            stubEnv({ DATABASE_RESUME_BUDGET_MS: unset })
            await createRealPorts(HOOKS)
            expect(createRealDataApiDb).toHaveBeenLastCalledWith(expect.objectContaining({ resumeBudgetMs: undefined }))
        }
        for (const bad of ['18s', '-1', '1.5', '900001']) {
            stubEnv({ DATABASE_RESUME_BUDGET_MS: bad })
            expect(() => assertRealEnv()).toThrow(/data-api.*DATABASE_RESUME_BUDGET_MS must be/s)
        }
        // A pg deployment does not read it.
        stubEnv({ DATABASE_TRANSPORT: 'pg', DATABASE_URL: 'postgres://u:p@localhost:5432/app' })
        expect(() => assertRealEnv()).not.toThrow()
    })

    it('DATABASE_SSL_MODE and DATABASE_SSL_ROOT_CERT reach the pg transport, and a malformed pair fails at boot', async () => {
        const createRealDb = vi.fn().mockReturnValue({})
        transportOverride.db = { createRealDb }
        const url = 'postgres://u:p@localhost:5432/app'
        stubEnv({ DATABASE_TRANSPORT: 'pg', DATABASE_URL: url })
        const { assertRealEnv, createRealPorts } = await import('./index')
        // Unset or empty is verify-full against Node's own roots: never no TLS.
        for (const unset of [undefined, '']) {
            stubEnv({ DATABASE_SSL_MODE: unset })
            await createRealPorts(HOOKS)
            expect(createRealDb).toHaveBeenLastCalledWith(url, { mode: 'verify-full', rootCert: undefined })
        }
        stubEnv({ DATABASE_SSL_MODE: 'verify-full', DATABASE_SSL_ROOT_CERT: '/var/runtime/ca-cert.pem' })
        await createRealPorts(HOOKS)
        expect(createRealDb).toHaveBeenLastCalledWith(url, {
            mode: 'verify-full',
            rootCert: '/var/runtime/ca-cert.pem',
        })
        stubEnv({ DATABASE_SSL_MODE: 'disable', DATABASE_SSL_ROOT_CERT: undefined })
        await createRealPorts(HOOKS)
        expect(createRealDb).toHaveBeenLastCalledWith(url, { mode: 'disable' })

        // libpq's other modes are not modes here, and a mode's name has one spelling.
        for (const bad of ['require', 'prefer', 'verify-ca', 'no-verify', 'VERIFY-FULL', 'true']) {
            stubEnv({ DATABASE_SSL_MODE: bad, DATABASE_SSL_ROOT_CERT: undefined })
            expect(() => assertRealEnv()).toThrow(/db-tls.*DATABASE_SSL_MODE must be one of verify-full, disable/s)
        }
        stubEnv({ DATABASE_SSL_MODE: 'disable', DATABASE_SSL_ROOT_CERT: '/var/runtime/ca-cert.pem' })
        expect(() => assertRealEnv()).toThrow(
            /db-tls.*DATABASE_SSL_ROOT_CERT is set, but DATABASE_SSL_MODE is disable/s,
        )
        stubEnv({ DATABASE_SSL_MODE: undefined, DATABASE_SSL_ROOT_CERT: 'certs/rds.pem' })
        expect(() => assertRealEnv()).toThrow(/db-tls.*DATABASE_SSL_ROOT_CERT must be an absolute path/s)
        // The boot check reads no file: the path SssbApp sets exists only on Lambda, and `sssb check-real-env` runs anywhere.
        stubEnv({ DATABASE_SSL_ROOT_CERT: '/nowhere/ca.pem' })
        expect(() => assertRealEnv()).not.toThrow()

        // A URL that would override the mode fails here too, before the adapter would refuse it.
        stubEnv({ DATABASE_SSL_ROOT_CERT: undefined, DATABASE_URL: `${url}?sslmode=require` })
        expect(() => assertRealEnv()).toThrow(/db-tls.*the database URL \(DATABASE_URL\) sets sslmode/s)
        stubEnv({ DATABASE_URL: url, NODE_PG_FORCE_NATIVE: '1' })
        expect(() => assertRealEnv()).toThrow(/db-tls.*NODE_PG_FORCE_NATIVE is set/s)
        stubEnv({ NODE_PG_FORCE_NATIVE: undefined })

        // A Data API deployment does not read them.
        stubEnv({ DATABASE_TRANSPORT: 'data-api', ...DATA_API_ENV, DATABASE_SSL_MODE: 'require' })
        expect(() => assertRealEnv()).not.toThrow()
    })

    it('an unknown transport fails instead of falling back to pg', async () => {
        stubEnv({ DATABASE_TRANSPORT: 'mysql', DATABASE_URL: 'postgres://u:p@localhost:5432/app' })
        const { createRealPorts } = await import('./index')
        await expect(createRealPorts(HOOKS)).rejects.toThrow(/DATABASE_TRANSPORT must be one of pg, data-api/)
    })

    it("each transport requires its own variables, and names its own cutover row when they're missing", async () => {
        const { assertRealEnv } = await import('./index')
        // From the same module registry as ./index (beforeEach resets it), or instanceof compares two classes.
        const { CutoverPendingError } = await import('../../ports/errors')
        stubEnv({ DATABASE_TRANSPORT: 'data-api', DATABASE_CLUSTER_ARN: DATA_API_ENV.DATABASE_CLUSTER_ARN })
        expect(() => assertRealEnv()).toThrow(CutoverPendingError)
        expect(() => assertRealEnv()).toThrow(/data-api.*DATABASE_SECRET_ARN, DATABASE_NAME/s)
        expect(() => assertRealEnv()).not.toThrow(/DATABASE_URL/)

        stubEnv({ DATABASE_TRANSPORT: 'pg' })
        expect(() => assertRealEnv()).toThrow(/cloud-accounts.*DATABASE_URL/s)
    })

    it('the Data API transport requires AWS_REGION even when no optional port calls AWS; pg does not', async () => {
        const { assertRealEnv } = await import('./index')
        const awsFree = { JOBS_RUNNER: 'in-process', STORAGE_PROVIDER: 'none', AWS_REGION: undefined }
        stubEnv({ DATABASE_TRANSPORT: 'data-api', ...DATA_API_ENV, ...awsFree })
        expect(() => assertRealEnv()).toThrow(/cloud-accounts.*Missing env: AWS_REGION\. /s)
        stubEnv({ DATABASE_TRANSPORT: 'pg', DATABASE_URL: 'postgres://u:p@localhost:5432/app' })
        expect(() => assertRealEnv()).not.toThrow()
    })
})

describe('the auth settings (AUTH_TENANCY, AUTH_ORG_SOURCE)', () => {
    const PG = { DATABASE_TRANSPORT: 'pg', DATABASE_URL: 'postgres://u:p@localhost:5432/app' }
    const IN_PROCESS = { JOBS_RUNNER: 'in-process' }

    it("unset, wrap Clerk to check each org's binding (safeinsights/sssb#438), handed to the ports and the in-process runner alike", async () => {
        stubEnv({ ...PG, ...IN_PROCESS })
        const { createRealPorts } = await import('./index')
        const ports = await createRealPorts(HOOKS)
        expect(ports.auth).not.toEqual({ kind: 'clerk' })
        expect(typeof ports.auth.getCurrentUser).toBe('function')
        expect((ports.jobs as unknown as { ports: { auth: unknown } }).ports.auth).toBe(ports.auth)
        await ports.db.getDb().destroy()
    })

    it.each([
        ['a single tenancy without its slug', { AUTH_TENANCY: 'single' }, 'AUTH_TENANT_SLUG'],
        [
            'a fixed org source without its slug',
            { AUTH_TENANCY: 'single', AUTH_TENANT_SLUG: 'harbor', AUTH_ORG_SOURCE: 'fixed' },
            'AUTH_HOME_ORG_SLUG',
        ],
    ])('%s fails at boot naming it and its cutover row', async (_, env, missing) => {
        stubEnv({ ...PG, ...env })
        const { createRealPorts } = await import('./index')
        await expect(createRealPorts(HOOKS)).rejects.toThrow(
            new RegExp(`auth-tenancy.*${missing}|${missing}.*auth-tenancy`, 's'),
        )
    })

    it('a single tenancy and a fixed org source wrap Clerk, handed to the ports and the in-process runner alike', async () => {
        stubEnv({
            ...PG,
            ...IN_PROCESS,
            AUTH_TENANCY: 'single',
            AUTH_TENANT_SLUG: 'harbor',
            AUTH_ORG_SOURCE: 'fixed',
            AUTH_HOME_ORG_SLUG: 'depot',
        })
        const { createRealPorts } = await import('./index')
        const ports = await createRealPorts(HOOKS)
        expect(ports.auth).not.toEqual({ kind: 'clerk' })
        expect(await ports.auth.listMembers('depot')).toEqual([])
        expect((ports.jobs as unknown as { ports: { auth: unknown } }).ports.auth).toBe(ports.auth)
        await ports.db.getDb().destroy()
    })

    it('a setting its choice does not use fails at boot rather than being ignored', async () => {
        const { assertRealEnv } = await import('./index')
        stubEnv({ ...PG, AUTH_TENANT_SLUG: 'harbor' })
        expect(() => assertRealEnv()).toThrow(/auth-tenancy.*AUTH_TENANCY is multi/s)
        stubEnv({ AUTH_TENANT_SLUG: undefined, AUTH_HOME_ORG_SLUG: 'depot' })
        expect(() => assertRealEnv()).toThrow(/auth-tenancy.*AUTH_ORG_SOURCE is provider/s)
    })

    it('a fixed org source with a multi tenancy fails at boot', async () => {
        const { assertRealEnv } = await import('./index')
        stubEnv({ ...PG, AUTH_ORG_SOURCE: 'fixed', AUTH_HOME_ORG_SLUG: 'depot' })
        expect(() => assertRealEnv()).toThrow(/auth-tenancy.*needs AUTH_TENANCY=single/s)
    })

    it("a fixed org source that would hand everyone the staff org's manage-all fails at boot", async () => {
        const { staffOrgSlug } = await import('@sssb/app-config/abilities')
        const { assertRealEnv } = await import('./index')
        stubEnv({
            ...PG,
            AUTH_TENANCY: 'single',
            AUTH_TENANT_SLUG: 'harbor',
            AUTH_ORG_SOURCE: 'fixed',
            AUTH_HOME_ORG_SLUG: staffOrgSlug,
            AUTH_DEFAULT_ROLE: 'restricted',
        })
        expect(() => assertRealEnv()).toThrow(/auth-tenancy.*manage-all/s)
        stubEnv({ AUTH_DEFAULT_ROLE: 'none' })
        expect(() => assertRealEnv()).not.toThrow()
    })

    it('a malformed CLERK_AUTHORIZED_PARTIES fails the preflight, naming the auth-dev row', async () => {
        const { assertRealEnv } = await import('./index')
        stubEnv({ ...PG, CLERK_AUTHORIZED_PARTIES: 'https://app.example.org/' })
        expect(() => assertRealEnv()).toThrow(/auth-dev.*CLERK_AUTHORIZED_PARTIES: .* is not a bare origin/s)
        stubEnv({ CLERK_AUTHORIZED_PARTIES: 'https://app.example.org' })
        expect(() => assertRealEnv()).not.toThrow()
    })

    it('CLERK_AUTHORIZED_PARTIES is required under NODE_ENV=production, naming auth-dev, and optional elsewhere', async () => {
        const { assertRealEnv, realEnvNotices } = await import('./index')
        const { CutoverPendingError } = await import('../../ports/errors')
        // A server serving a build, with it unset: refused, as a missing variable of the auth-dev row.
        stubEnv({ ...PG, NODE_ENV: 'production', CLERK_AUTHORIZED_PARTIES: undefined })
        let refused: unknown
        try {
            assertRealEnv()
        } catch (error) {
            refused = error
        }
        expect(refused).toBeInstanceOf(CutoverPendingError)
        expect((refused as Error).message).toMatch(/Missing env: CLERK_AUTHORIZED_PARTIES\./)
        expect(String(refused)).toMatch(/auth-dev/)
        // Set, it passes.
        stubEnv({ CLERK_AUTHORIZED_PARTIES: 'https://app.example.org' })
        expect(() => assertRealEnv()).not.toThrow()
        // Under next dev it is optional, and the preflight's notice says a production build would refuse.
        stubEnv({
            NODE_ENV: 'development',
            NEXT_PUBLIC_CLERK_KEYLESS_DISABLED: '1',
            CLERK_AUTHORIZED_PARTIES: undefined,
        })
        expect(() => assertRealEnv()).not.toThrow()
        expect(realEnvNotices()).toEqual([
            expect.stringMatching(/unset.*production build \(NODE_ENV=production\) requires it/s),
        ])
        // And in a test run or a job program, with no NODE_ENV of a build.
        stubEnv({ NODE_ENV: 'test', NEXT_PUBLIC_CLERK_KEYLESS_DISABLED: undefined })
        expect(() => assertRealEnv()).not.toThrow()
    })

    it('a malformed PUBLIC_ORIGIN or SSSB_EDGE fails the preflight, naming domains-and-certs; both are optional', async () => {
        const { assertRealEnv } = await import('./index')
        stubEnv({ ...PG, PUBLIC_ORIGIN: 'https://app.example.org/' })
        expect(() => assertRealEnv()).toThrow(/domains-and-certs.*PUBLIC_ORIGIN .* is not a bare origin/s)
        stubEnv({ PUBLIC_ORIGIN: 'https://app.example.org', SSSB_EDGE: 'yes' })
        expect(() => assertRealEnv()).toThrow(/domains-and-certs.*SSSB_EDGE "yes"/s)
        stubEnv({ SSSB_EDGE: 'cloudfront', AWS_LAMBDA_FUNCTION_NAME: undefined })
        expect(() => assertRealEnv()).toThrow(/domains-and-certs.*SSSB_EDGE is set off Lambda/s)
        stubEnv({ AWS_LAMBDA_FUNCTION_NAME: 'app-server' })
        expect(() => assertRealEnv()).not.toThrow()
        stubEnv({ PUBLIC_ORIGIN: undefined, SSSB_EDGE: undefined, AWS_LAMBDA_FUNCTION_NAME: undefined })
        expect(() => assertRealEnv()).not.toThrow()
    })

    it('a malformed PERSONAL_DATA_EXPORT_MAX_BYTES fails the preflight, naming personal-data-export-size; it is optional', async () => {
        const { assertRealEnv } = await import('./index')
        stubEnv({ ...PG, PERSONAL_DATA_EXPORT_MAX_BYTES: '25MB' })
        expect(() => assertRealEnv()).toThrow(/personal-data-export-size.*PERSONAL_DATA_EXPORT_MAX_BYTES "25MB"/s)
        stubEnv({ PERSONAL_DATA_EXPORT_MAX_BYTES: '52428800' })
        expect(() => assertRealEnv()).not.toThrow()
        stubEnv({ PERSONAL_DATA_EXPORT_MAX_BYTES: undefined })
        expect(() => assertRealEnv()).not.toThrow()
    })
})

describe('realEnvNotices: what `sssb check-real-env` says after a pass (safeinsights/sssb#192)', () => {
    // An environment the Clerk adapter would run in under next dev as well, so the notices below are about the parties.
    const READY = { CLERK_SECRET_KEY: 'sk', NEXT_PUBLIC_CLERK_KEYLESS_DISABLED: '1' }

    it('says CLERK_AUTHORIZED_PARTIES is unset, and nothing once it is set', async () => {
        const { realEnvNotices } = await import('./index')
        expect(realEnvNotices(READY)).toEqual([expect.stringMatching(/CLERK_AUTHORIZED_PARTIES is unset.*any origin/)])
        expect(realEnvNotices({ ...READY, CLERK_AUTHORIZED_PARTIES: 'https://app.example.org' })).toEqual([])
    })

    // safeinsights/sssb#222's review, A3: the preflight of `dev:real` has no NODE_ENV=development of its own.
    it('says what next dev would do with an environment that lacks the keyless flag, unless this process is that', async () => {
        const { realEnvNotices } = await import('./index')
        const parties = { CLERK_SECRET_KEY: 'sk', CLERK_AUTHORIZED_PARTIES: 'https://a.example' }
        for (const NODE_ENV of ['test', undefined]) {
            expect(realEnvNotices({ ...parties, NODE_ENV })).toEqual([
                expect.stringMatching(
                    /under next dev .*NODE_ENV=development.* would refuse every request.*NEXT_PUBLIC_CLERK_KEYLESS_DISABLED=1/s,
                ),
            ])
            expect(realEnvNotices({ ...parties, NODE_ENV, NEXT_PUBLIC_CLERK_KEYLESS_DISABLED: 'true' })).toEqual([])
        }
        // A production process is not going to be `next dev`, and a development one is judged by assertRealEnv itself.
        expect(realEnvNotices({ ...parties, NODE_ENV: 'production' })).toEqual([])
        expect(realEnvNotices({ ...parties, NODE_ENV: 'development' })).toEqual([])
    })

    it('has assertRealEnv refuse what the Clerk adapter would, naming the auth-dev row', async () => {
        const { assertRealEnv } = await import('./index')
        stubEnv({ DATABASE_TRANSPORT: 'pg', DATABASE_URL: 'postgres://u:p@localhost:5432/app' })
        stubEnv({ NODE_ENV: 'development', NEXT_PUBLIC_CLERK_KEYLESS_DISABLED: undefined })
        expect(() => assertRealEnv()).toThrow(/auth-dev.*NEXT_PUBLIC_CLERK_KEYLESS_DISABLED=1/s)
        stubEnv({ NEXT_PUBLIC_CLERK_KEYLESS_DISABLED: '1' })
        expect(() => assertRealEnv()).not.toThrow()
        // A job program or a test run, with the secret key and no flag, is not refused.
        stubEnv({ NODE_ENV: 'test', NEXT_PUBLIC_CLERK_KEYLESS_DISABLED: undefined })
        expect(() => assertRealEnv()).not.toThrow()
    })

    it('reads the process environment unless given one, and never fails the preflight it follows', async () => {
        const { assertRealEnv, realEnvNotices } = await import('./index')
        stubEnv({ DATABASE_TRANSPORT: 'pg', DATABASE_URL: 'postgres://u:p@localhost:5432/app' })
        expect(() => assertRealEnv()).not.toThrow()
        stubEnv({ NEXT_PUBLIC_CLERK_KEYLESS_DISABLED: '1' })
        expect(realEnvNotices()).toHaveLength(1)
        stubEnv({ CLERK_AUTHORIZED_PARTIES: 'https://app.example.org' })
        expect(realEnvNotices()).toEqual([])
    })

    it('flags a misspelled name, which does nothing though a value looks set', async () => {
        const { realEnvNotices } = await import('./index')
        const notices = realEnvNotices({
            ...READY,
            CLERK_AUTHORISED_PARTIES: 'https://app.example.org',
            clerk_authorized_parties: 'https://app.example.org',
        })
        expect(notices).toHaveLength(3)
        expect(notices[0]).toMatch(/CLERK_AUTHORIZED_PARTIES is unset/)
        expect(notices.slice(1).join('\n')).toMatch(
            /CLERK_AUTHORISED_PARTIES is set, but the setting is read as CLERK_AUTHORIZED_PARTIES only/,
        )
        expect(notices.slice(1).join('\n')).toMatch(/clerk_authorized_parties is set/)
        // With the real one set as well, the misspelling is still named: it does nothing, and may be a stale copy.
        expect(
            realEnvNotices({ ...READY, CLERK_AUTHORIZED_PARTIES: 'https://a.example', CLERK_AUTHORISED_PARTIES: 'x' }),
        ).toEqual([expect.stringMatching(/CLERK_AUTHORISED_PARTIES is set/)])
    })

    it('takes another case of the name for the variable itself on Windows, where the environment ignores case', async () => {
        const { realEnvNotices } = await import('./index')
        const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
        try {
            Object.defineProperty(process, 'platform', { value: 'win32' })
            expect(
                realEnvNotices({
                    ...READY,
                    Clerk_Authorized_Parties: 'https://a.example',
                    CLERK_AUTHORIZED_PARTIES: 'x',
                }),
            ).toEqual([])
            // A spelling that is not the name in another case is still a misspelling there.
            expect(
                realEnvNotices({ ...READY, CLERK_AUTHORISED_PARTIES: 'x', CLERK_AUTHORIZED_PARTIES: 'y' }),
            ).toHaveLength(1)
        } finally {
            Object.defineProperty(process, 'platform', platform)
        }
    })

    it('leaves other Clerk variables alone', async () => {
        const { realEnvNotices } = await import('./index')
        expect(
            realEnvNotices({ ...READY, CLERK_AUTHORIZED_PARTIES: 'https://a.example', CLERK_JWT_KEY: 'key' }),
        ).toEqual([])
    })
})

describe('the optional ports follow their switches, and a port switched off is absent', () => {
    const PG = { DATABASE_TRANSPORT: 'pg', DATABASE_URL: 'postgres://u:p@localhost:5432/app' }
    const ALL_OFF = Object.fromEntries(Object.values(OPTIONAL_PORTS).map(({ variable }) => [variable, 'none']))
    const OPTIONAL_SETTINGS = ['ANTHROPIC_API_KEY', 'MAILGUN_DOMAIN', 'MAILGUN_API_KEY', 'EMAIL_FROM']
    const OPTIONAL_SETTINGS_ALL = [
        ...OPTIONAL_SETTINGS,
        'MAILGUN_WEBHOOK_SIGNING_KEY',
        'JOBS_CODEBUILD_PROJECT',
        'STORAGE_BUCKET',
        'AWS_REGION',
    ]

    it('unset switches are the defaults: every optional port is on, as before the switches', async () => {
        stubEnv(PG)
        const { createRealPorts } = await import('./index')
        const ports = await createRealPorts(HOOKS)
        expect(loaded).toMatchObject({ llm: 1, email: 1, codebuild: 1, inProcess: 0, storage: 1 })
        expect([ports.llm, ports.email, ports.jobs, ports.storage]).toEqual([
            { kind: 'anthropic' },
            { kind: 'mailgun' },
            { kind: 'codebuild' },
            { kind: 's3' },
        ])
        // The CodeBuild runner gets the database it records builds in, the shared secret it mints each build's
        // completion token under (safeinsights/sssb#329), and the registry's handler for a lost one
        // (safeinsights/sssb#231), without which it would have no sweep.
        expect(codebuildArgs.last.slice(2)).toEqual([ports.db, 'secret', failLostJob])
        await ports.db.getDb().destroy()
    })

    it('every port off: none of their settings is required, no adapter loads, and each call names its switch', async () => {
        stubEnv({ ...PG, ...ALL_OFF })
        stubEnv(Object.fromEntries(OPTIONAL_SETTINGS_ALL.map((name) => [name, undefined])))
        const { createRealPorts } = await import('./index')
        const { AbsentPortError } = await import('./absent')
        const ports = await createRealPorts(HOOKS)
        expect(loaded).toMatchObject({ llm: 0, email: 0, codebuild: 0, inProcess: 0, storage: 0 })
        const job = { id: 'j', kind: 'k', tenantId: 't', orgId: null, payload: {} }
        const message = { to: 'a@example.com', subject: 's', html: 'h', text: 't' }
        await expect(ports.llm.complete({ messages: [] } as never)).rejects.toThrow(AbsentPortError)
        await expect(ports.llm.complete({ messages: [] } as never)).rejects.toThrow(/LLM_PROVIDER=none/)
        expect(() => ports.llm.stream({ messages: [] } as never)).toThrow(/the llm port is absent.*LLM_PROVIDER/)
        await expect(ports.llm.runToolLoop({} as never)).rejects.toThrow(/LLM_PROVIDER=none/)
        await expect(ports.email.send(message)).rejects.toThrow(/the email port is absent.*EMAIL_PROVIDER=none/)
        await expect(ports.jobs.start(job)).rejects.toThrow(/the jobs port is absent.*JOBS_RUNNER=none.*job-runner/)
        // Every storage method, each named so a missing one is the failure's own line.
        const storageCalls: Record<keyof typeof ports.storage, () => Promise<unknown>> = {
            put: () => ports.storage.put('k', 'body', 'text/plain'),
            get: () => ports.storage.get('k'),
            getSignedDownloadUrl: () => ports.storage.getSignedDownloadUrl('k'),
            createUploadTarget: () => ports.storage.createUploadTarget('k', { contentType: 'text/plain', maxBytes: 1 }),
            list: () => ports.storage.list(''),
            delete: () => ports.storage.delete(['k']),
            copy: () => ports.storage.copy('a', 'b'),
            head: () => ports.storage.head('k'),
        }
        for (const [method, call] of Object.entries(storageCalls)) {
            await expect(call(), method).rejects.toThrow(AbsentPortError)
            await expect(call(), method).rejects.toThrow(/the storage port is absent.*STORAGE_PROVIDER=none/)
        }
        await ports.db.getDb().destroy()
    })

    describe('STORAGE_PROVIDER=s3-compatible', () => {
        const COMPATIBLE = {
            ...PG,
            STORAGE_PROVIDER: 's3-compatible',
            JOBS_RUNNER: 'in-process',
            STORAGE_BUCKET: 'media',
            STORAGE_ENDPOINT: 'https://acct123.r2.example.com',
            STORAGE_REGION: 'auto',
            STORAGE_ACCESS_KEY_ID: 'key-id',
            STORAGE_SECRET_ACCESS_KEY: 'key-secret',
            STORAGE_UPLOAD_TARGET: 'none',
            // What `s3` would read, and what Lambda reserves: neither is used, nor required.
            AWS_REGION: undefined,
            STORAGE_FORCE_PATH_STYLE: undefined,
        }

        it('builds the adapter on the store’s own settings, never on AWS_REGION or the AWS key pair', async () => {
            stubEnv({ ...COMPATIBLE, STORAGE_FORCE_PATH_STYLE: 'true', AWS_ACCESS_KEY_ID: 'lambda-role-key' })
            const { createRealPorts } = await import('./index')
            const ports = await createRealPorts(HOOKS)
            expect(loaded.storage).toBe(1)
            expect(ports.storage).toEqual({
                kind: 's3-compatible',
                settings: {
                    bucket: 'media',
                    endpoint: 'https://acct123.r2.example.com',
                    region: 'auto',
                    accessKeyId: 'key-id',
                    secretAccessKey: 'key-secret',
                    uploadTarget: 'none',
                    forcePathStyle: 'true',
                },
            })
            await ports.db.getDb().destroy()
        })

        it('fails at boot without its settings, naming each missing one and the rows that hold them', async () => {
            const { assertRealEnv } = await import('./index')
            stubEnv({ ...COMPATIBLE, STORAGE_ENDPOINT: undefined, STORAGE_SECRET_ACCESS_KEY: undefined })
            expect(() => assertRealEnv()).toThrow(
                /storage-compatible-store, storage-compatible-credentials.*Missing env: STORAGE_ENDPOINT, STORAGE_SECRET_ACCESS_KEY\. /s,
            )
            for (const name of [
                'STORAGE_BUCKET',
                'STORAGE_ENDPOINT',
                'STORAGE_REGION',
                'STORAGE_ACCESS_KEY_ID',
                'STORAGE_SECRET_ACCESS_KEY',
                'STORAGE_UPLOAD_TARGET',
            ]) {
                stubEnv({ ...COMPATIBLE, [name]: undefined })
                expect(() => assertRealEnv(), name).toThrow(new RegExp(`Missing env: ${name}\\. `))
            }
        })

        it('leaves STORAGE_FORCE_PATH_STYLE optional, and the upload target explicit rather than defaulted', async () => {
            const { assertRealEnv } = await import('./index')
            stubEnv({ ...COMPATIBLE, STORAGE_FORCE_PATH_STYLE: undefined })
            expect(() => assertRealEnv()).not.toThrow()
            stubEnv({ STORAGE_UPLOAD_TARGET: '' })
            expect(() => assertRealEnv()).toThrow(/Missing env: STORAGE_UPLOAD_TARGET\. /)
        })

        it('refuses at preflight what the adapter would refuse at boot: a present value is not enough', async () => {
            const { assertRealEnv } = await import('./index')
            stubEnv(COMPATIBLE)
            expect(() => assertRealEnv()).not.toThrow()
            for (const accepted of ['post', 'put', 'none']) {
                stubEnv({ ...COMPATIBLE, STORAGE_UPLOAD_TARGET: accepted })
                expect(() => assertRealEnv(), accepted).not.toThrow()
            }
            for (const [name, value, message] of [
                ['STORAGE_UPLOAD_TARGET', 'POST', /STORAGE_UPLOAD_TARGET must be post, put or none/],
                ['STORAGE_FORCE_PATH_STYLE', '1', /STORAGE_FORCE_PATH_STYLE must be true or false/],
                ['STORAGE_ENDPOINT', 'acct.r2.example.com', /STORAGE_ENDPOINT must be an http\(s\) URL/],
            ] as const) {
                stubEnv({ ...COMPATIBLE, [name]: value })
                expect(() => assertRealEnv(), name).toThrow(message)
                // The form check-real-env prints, with the row that holds the setting.
                expect(() => assertRealEnv(), name).toThrow(/open cutover items: storage-compatible-store\./)
            }
        })

        it('is its own choice: the `s3` settings do not select it, nor its settings select it', async () => {
            const { assertRealEnv } = await import('./index')
            // Every store setting present, switch unset: still `s3`, which wants AWS_REGION.
            stubEnv({ ...COMPATIBLE, STORAGE_PROVIDER: undefined })
            expect(() => assertRealEnv()).toThrow(/Missing env: AWS_REGION\. /)
        })
    })

    it('JOBS_RUNNER=in-process needs no CodeBuild project and never loads the CodeBuild runner', async () => {
        stubEnv({ ...PG, JOBS_RUNNER: 'in-process', JOBS_CODEBUILD_PROJECT: undefined })
        const { createRealPorts } = await import('./index')
        const ports = await createRealPorts(HOOKS)
        // The registry's hook built it, with the deployment's own ports; this module loaded no runner of its own.
        expect(loaded).toMatchObject({ codebuild: 0, inProcess: 0 })
        expect(ports.jobs).toMatchObject({ kind: 'in-process' })
        const given = (ports.jobs as unknown as { ports: Record<string, unknown> }).ports
        expect(given['db']).toBe(ports.db)
        expect(given['storage']).toBe(ports.storage)
        expect(given['email']).toBe(ports.email)
        expect(given['llm']).toBe(ports.llm)
        expect(given['auth']).toBe(ports.auth)
        await ports.db.getDb().destroy()
    })

    it("JOBS_RUNNER=in-process without the registry's hook fails at boot, naming what is missing", async () => {
        stubEnv({ ...PG, JOBS_RUNNER: 'in-process' })
        const { createRealPorts } = await import('./index')
        await expect(createRealPorts()).rejects.toThrow(/JOBS_RUNNER=in-process needs the adapter registry/)
    })

    it('takes no hooks at all for the other runners, as it did before', async () => {
        stubEnv(PG)
        const { createRealPorts } = await import('./index')
        const ports = await createRealPorts()
        expect(ports.jobs).toEqual({ kind: 'codebuild' })
        await ports.db.getDb().destroy()
    })

    it('a switch with an unknown value fails at boot instead of falling back', async () => {
        const { assertRealEnv } = await import('./index')
        for (const [variable, value] of [
            ['LLM_PROVIDER', 'openai'],
            ['EMAIL_PROVIDER', 'off'],
            ['INBOUND_EMAIL_PROVIDER', 'ses'],
            ['JOBS_RUNNER', 'lambda'],
            ['STORAGE_PROVIDER', 'gcs'],
        ] as const) {
            stubEnv({ ...PG, [variable]: value })
            expect(() => assertRealEnv(), variable).toThrow(
                new RegExp(`${variable} must be one of .* \\(got "${value}"\\)`),
            )
            stubEnv({ [variable]: undefined })
        }
    })

    it('a port switched on still requires its settings, naming its cutover row', async () => {
        const { assertRealEnv } = await import('./index')
        stubEnv({ ...PG, ...ALL_OFF, EMAIL_PROVIDER: 'mailgun', MAILGUN_API_KEY: undefined })
        expect(() => assertRealEnv()).toThrow(/email-outbound.*Missing env: MAILGUN_API_KEY\. /s)
        stubEnv({ EMAIL_PROVIDER: 'none', STORAGE_PROVIDER: 's3', STORAGE_BUCKET: undefined, AWS_REGION: undefined })
        expect(() => assertRealEnv()).toThrow(/cloud-accounts.*Missing env: STORAGE_BUCKET, AWS_REGION\. /s)
    })

    describe("the erasure log's key (cutover row erasure-log-key)", () => {
        const KEY = 'k'.repeat(32)
        const S3_COMPATIBLE = {
            STORAGE_ENDPOINT: 'https://acct123.r2.example.com',
            STORAGE_REGION: 'auto',
            STORAGE_ACCESS_KEY_ID: 'key-id',
            STORAGE_SECRET_ACCESS_KEY: 'key-secret',
            STORAGE_UPLOAD_TARGET: 'none',
        }
        const withStorage = (storage: string, extra: Record<string, string | undefined> = {}) =>
            stubEnv({ ...PG, STORAGE_PROVIDER: storage, ERASURE_LOG_KEY: undefined, ...extra })

        it('is required where there is storage, naming its row', async () => {
            const { assertRealEnv } = await import('./index')
            const { CutoverPendingError } = await import('../../ports/errors')
            for (const storage of ['s3', 's3-compatible']) {
                withStorage(storage, S3_COMPATIBLE)
                expect(() => assertRealEnv(), storage).toThrow(CutoverPendingError)
                expect(() => assertRealEnv(), storage).toThrow(/erasure-log-key.*Missing env: ERASURE_LOG_KEY\. /s)
            }
            withStorage('s3', { ERASURE_LOG_KEY: KEY })
            expect(() => assertRealEnv()).not.toThrow()
        })

        it('is satisfied by ERASURE_LOG_KEY_SECRET_ARN alone', async () => {
            const { assertRealEnv } = await import('./index')
            withStorage('s3', { ERASURE_LOG_KEY_SECRET_ARN: 'arn:aws:secretsmanager:us-east-1:000000000000:secret:k' })
            expect(() => assertRealEnv()).not.toThrow()
        })

        it('refuses a key given directly that is shorter than 32 characters', async () => {
            const { assertRealEnv } = await import('./index')
            const { CutoverPendingError } = await import('../../ports/errors')
            withStorage('s3', { ERASURE_LOG_KEY: 'short' })
            expect(() => assertRealEnv()).toThrow(CutoverPendingError)
            expect(() => assertRealEnv()).toThrow(/erasure-log-key.*at least 32 characters/s)
        })

        // safeinsights/sssb#405: a CodeBuild job build (one the runner handed a JOB_COMPLETION_TOKEN) boots without the
        // server's own secrets, the key and WEBHOOK_SECRET; the server, which never holds a token, still needs both.
        it('is not required of a CodeBuild job build, nor is WEBHOOK_SECRET', async () => {
            const { assertRealEnv } = await import('./index')
            withStorage('s3', { WEBHOOK_SECRET: undefined })
            expect(() => assertRealEnv()).toThrow(/Missing env: WEBHOOK_SECRET, ERASURE_LOG_KEY\. /)
            withStorage('s3', { WEBHOOK_SECRET: undefined, JOB_COMPLETION_TOKEN: 't.j.m' })
            expect(() => assertRealEnv()).not.toThrow()
            // Only where jobs run on CodeBuild, the one runner that hands out tokens: elsewhere a token waives nothing.
            withStorage('s3', { WEBHOOK_SECRET: undefined, JOB_COMPLETION_TOKEN: 't.j.m', JOBS_RUNNER: 'in-process' })
            expect(() => assertRealEnv()).toThrow(/Missing env: WEBHOOK_SECRET, ERASURE_LOG_KEY\. /)
            // A weak key handed to a build anyway is still refused.
            withStorage('s3', { JOB_COMPLETION_TOKEN: 't.j.m', JOBS_RUNNER: undefined, ERASURE_LOG_KEY: 'short' })
            expect(() => assertRealEnv()).toThrow(/erasure-log-key.*at least 32 characters/s)
        })

        it('a job build gets a CodeBuild port with no secret, and a key reader that says why it has none', async () => {
            withStorage('s3', { WEBHOOK_SECRET: undefined, JOB_COMPLETION_TOKEN: 't.j.m' })
            const { createRealPorts } = await import('./index')
            const ports = await createRealPorts(HOOKS)
            expect(codebuildArgs.last[3]).toBeUndefined()
            // A blank secret, which the boot check reads as missing, is none either (round 2 of the review).
            withStorage('s3', { WEBHOOK_SECRET: '', JOB_COMPLETION_TOKEN: 't.j.m' })
            await (await createRealPorts(HOOKS)).db.getDb().destroy()
            expect(codebuildArgs.last[3]).toBeUndefined()
            await expect(ports.erasureLogKey()).rejects.toThrow(/a CodeBuild job build holds no erasure log key/)
            await ports.db.getDb().destroy()
        })

        it('is not required without storage', async () => {
            const { assertRealEnv } = await import('./index')
            withStorage('none')
            expect(() => assertRealEnv()).not.toThrow()
            // Not even a weak one is checked: no log is kept.
            withStorage('none', { ERASURE_LOG_KEY: 'short' })
            expect(() => assertRealEnv()).not.toThrow()
        })
    })
})

/**
 * The environment a real deployment must set, held to a committed snapshot (ADR-0014 part 10): a new required
 * variable is breaking, filed as a `minor` changeset, and `.github/scripts/require-changeset.sh` fails a PR that
 * changes the snapshot without one. Read from what `assertRealEnv` refuses on an empty environment, so the snapshot is
 * what a deployment meets at boot (`REQUIRED_ENV`, `DATABASE_ENV` and the optional ports' settings) and nothing is
 * exported to be tested: per transport with every optional port at its default, and, under `ports`, what each choice
 * of each optional port's switch adds to a deployment that switches every other one off. A plain JSON file compared
 * with `toEqual`, never a Vitest snapshot, which `vitest -u` would rewrite.
 */
describe('the required environment', () => {
    const SNAPSHOT = path.resolve(
        path.dirname(fileURLToPath(import.meta.url)),
        '../../../release-snapshots/required-env.json',
    )
    const COMMENT =
        'The environment variables a real deployment must set (assertRealEnv, under NODE_ENV=production), per DATABASE_TRANSPORT with every ' +
        "optional port at its default, under 'ports' what each choice of an optional port's switch requires, and under " +
        "'auth' what each choice of AUTH_TENANCY, AUTH_ORG_SOURCE and AUTH_SECOND_FACTOR requires, from " +
        "packages/kit/src/adapters/real/index.test.ts. A new one breaks every deployment that lacks it: change this file only with a 'minor' " +
        'changeset (ADR-0014 part 10; .github/scripts/require-changeset.sh).'

    /** The variables `assertRealEnv` names as missing when nothing at all is set but the transport and `switches`. */
    async function requiredOn(transport: string, switches: Record<string, string> = {}): Promise<string[]> {
        const { assertRealEnv } = await import('./index')
        for (const name of Object.keys(process.env)) vi.stubEnv(name, undefined)
        // A deployment's server serves a build: NODE_ENV=production, which some variables are required under.
        vi.stubEnv('NODE_ENV', 'production')
        vi.stubEnv('DATABASE_TRANSPORT', transport)
        stubEnv(switches)
        let message = ''
        try {
            assertRealEnv()
        } catch (error) {
            message = (error as Error).message
        }
        vi.unstubAllEnvs()
        const missing = /Missing env: ([A-Z0-9_, ]+)\. /.exec(message)?.[1]
        if (missing === undefined) throw new Error(`assertRealEnv on an empty environment said: "${message}"`)
        return missing.split(', ').sort()
    }

    /** What each choice of each optional port's switch requires beyond a deployment with every such port off. */
    async function requiredByPorts(): Promise<Record<string, Record<string, string[]>>> {
        const allOff = Object.fromEntries(Object.values(OPTIONAL_PORTS).map(({ variable }) => [variable, 'none']))
        const baseline = new Set(await requiredOn('pg', allOff))
        const result: Record<string, Record<string, string[]>> = {}
        for (const { variable, env } of Object.values(OPTIONAL_PORTS)) {
            result[variable] = {}
            for (const choice of Object.keys(env)) {
                const required = await requiredOn('pg', { ...allOff, [variable]: choice })
                result[variable][choice] = required.filter((name) => !baseline.has(name))
            }
        }
        return result
    }

    /** What each choice of the three auth settings requires beyond a deployment on the defaults. */
    async function requiredByAuth(): Promise<Record<string, Record<string, string[]>>> {
        const baseline = new Set(await requiredOn('pg'))
        const result: Record<string, Record<string, string[]>> = {
            AUTH_TENANCY: {},
            AUTH_ORG_SOURCE: {},
            AUTH_SECOND_FACTOR: {},
        }
        for (const [variable, choices] of [
            ['AUTH_TENANCY', AUTH_TENANCY_CHOICES],
            ['AUTH_ORG_SOURCE', AUTH_ORG_SOURCE_CHOICES],
            ['AUTH_SECOND_FACTOR', AUTH_SECOND_FACTOR_CHOICES],
        ] as const) {
            for (const choice of choices) {
                const required = await requiredOn('pg', { [variable]: choice })
                result[variable]![choice] = required.filter((name) => !baseline.has(name))
            }
        }
        return result
    }

    it('is the committed snapshot: a change is a minor changeset', async () => {
        const actual: Record<string, unknown> = { $comment: COMMENT }
        for (const transport of DATABASE_TRANSPORTS) actual[transport] = await requiredOn(transport)
        actual['ports'] = await requiredByPorts()
        actual['auth'] = await requiredByAuth()
        const committed: unknown = JSON.parse(readFileSync(SNAPSHOT, 'utf8'))
        expect(
            actual,
            `${path.basename(SNAPSHOT)} differs from what assertRealEnv requires. If the change is meant, every ` +
                "deployment without it stops booting: write this into the file and add a 'minor' changeset that says " +
                `so (Kind operator, Action required):\n${JSON.stringify(actual, null, 4)}\n`,
        ).toEqual(committed)
    })

    // `createRealPorts` reads its variables through `need(name)`, which throws when one is missing: a name read there
    // and not required by `assertRealEnv` would stop a deployment from booting while the snapshot above stayed green.
    it('covers every variable the real ports need', async () => {
        const source = readFileSync(path.join(import.meta.dirname, 'index.ts'), 'utf8')
        const needed = [...source.matchAll(/\bneed\(\s*'([A-Z0-9_]+)'\s*\)/g)].flatMap((m) => m[1] ?? [])
        expect(needed.length).toBeGreaterThan(0)
        expect(source).not.toMatch(/\bneed\(\s*[^'\s)]/) // a name not written as a literal could not be checked here
        const required = new Set<string>()
        for (const transport of DATABASE_TRANSPORTS) for (const name of await requiredOn(transport)) required.add(name)
        // Variables only a non-default choice reads (`s3-compatible`'s) count too.
        for (const choices of Object.values(await requiredByPorts()))
            for (const names of Object.values(choices)) for (const name of names) required.add(name)
        expect(needed.filter((name) => !required.has(name))).toEqual([])
    })
})

/**
 * Analytics in a real deployment without `POSTHOG_KEY`. It used to be the simulated world's fake, which writes every
 * capture and reads every flag under `.data/` in the working directory: on Lambda that is inside the deployment
 * package (Next's standalone server changes to its own directory), which is read-only, so sending an invite (which
 * awaits a capture) would most likely fail in any deployment without a key. It is now a no-op
 * that touches no file. The data directory here cannot be created (its parent is a file), as `.data` cannot be in a
 * read-only directory, so a single filesystem write fails the test.
 */
describe('analytics in real mode', () => {
    const PG = { DATABASE_TRANSPORT: 'pg', DATABASE_URL: 'postgres://u:p@localhost:5432/app' }

    it('without a key captures nothing, answers every flag with its default, and touches no file', async () => {
        const dir = makeTestTmpDir('real-analytics-')
        const blocker = path.join(dir, 'a-file')
        writeFileSync(blocker, '')
        stubEnv({ ...PG, POSTHOG_KEY: undefined, APP_DATA_DIR: path.join(blocker, 'data') })
        const { createRealPorts } = await import('./index')
        const ports = await createRealPorts(HOOKS)
        await expect(ports.analytics.capture('org_invite_sent', { role: 'member' }, 'user-1')).resolves.toBeUndefined()
        await expect(ports.analytics.isFlagEnabled('demo-banner')).resolves.toBe(false)
        await expect(ports.analytics.isFlagEnabled('demo-banner', true)).resolves.toBe(true)
        expect(readdirSync(dir)).toEqual(['a-file'])
        await ports.db.getDb().destroy()
    })

    it('with a key is the PostHog adapter', async () => {
        stubEnv({ ...PG, POSTHOG_KEY: 'phc_test' })
        const { createRealPorts } = await import('./index')
        const ports = await createRealPorts(HOOKS)
        expect(ports.analytics).toEqual({ kind: 'posthog' })
        await ports.db.getDb().destroy()
    })
})

/**
 * `sssb check-real-env` (the `dev:real` preflight) bundles this module as CommonJS, every dynamic import's target
 * included, and CommonJS refuses the adapter registry's top-level await. So nothing this module can load may reach the
 * registry: not the notification modules, and not the app's job handlers (`@sssb/app-config/jobs`), which may import
 * anything an app module may. Read from esbuild's own account of what it bundled, with the fixture as the seam.
 */
describe('the real ports, as the dev:real preflight bundles them', () => {
    it("reach neither the adapter registry, the server's libraries, nor the app's job handlers", async () => {
        const { build } = await import('esbuild')
        const here = import.meta.dirname
        const result = await build({
            entryPoints: [path.join(here, 'index.ts')],
            bundle: true,
            write: false,
            platform: 'node',
            format: 'cjs',
            metafile: true,
            logLevel: 'silent',
            packages: 'external',
            alias: { '@sssb/app-config': path.resolve(here, '../../../test-fixture/app-config') },
        })
        const reached = [
            ...Object.keys(result.metafile.inputs),
            ...Object.values(result.metafile.outputs).flatMap((output) => output.imports.map((i) => i.path)),
        ]
        expect(reached.some((file) => file.endsWith(path.join('adapters', 'real', 'index.ts')))).toBe(true)
        expect(
            reached.filter((file) => /adapters[\\/]index\.ts$|server-lib[\\/]|app-config[\\/]jobs/.test(file)),
        ).toEqual([])
        // Nor a fake adapter: a real deployment never serves one (the keyless analytics case above is why).
        expect(reached.filter((file) => /adapters[\\/]fake[\\/]/.test(file))).toEqual([])
    })
})

/**
 * What a deployment loads as the real ports load, before it has chosen anything: the vendor SDKs `adapters/real/index`
 * reaches by static imports alone. None of the SDKs a choice brings (a database transport's, PostHog's, an optional
 * port's, named in `CHOSEN`) may be among them; Clerk's must be, which shows the walk saw the auth adapter. Those
 * load only when chosen (dynamic imports), storage's S3 SDK among them; auth (Clerk) serves every deployment.
 * And the Data API transport, once chosen, loads no `pg`. Read from esbuild's account of the bundle, following static
 * edges only.
 */
describe('the vendor SDKs the real ports load before anything is chosen', () => {
    /** The packages `entry` reaches by static imports alone (dynamic ones are not followed). */
    async function staticPackages(entry: string): Promise<string[]> {
        const { build } = await import('esbuild')
        const here = import.meta.dirname
        const result = await build({
            entryPoints: [path.join(here, entry)],
            bundle: true,
            write: false,
            platform: 'node',
            format: 'esm',
            metafile: true,
            logLevel: 'silent',
            packages: 'external',
            alias: { '@sssb/app-config': path.resolve(here, '../../../test-fixture/app-config') },
        })
        const inputs = result.metafile.inputs
        const start = Object.keys(inputs).find((file) => file.endsWith(path.join('adapters', 'real', entry)))
        if (start === undefined) throw new Error(`esbuild did not bundle ${entry}`)
        const seen = new Set([start])
        const packages = new Set<string>()
        const queue = [start]
        while (queue.length > 0) {
            for (const edge of inputs[queue.shift() as string]?.imports ?? []) {
                if (edge.kind === 'dynamic-import') continue
                if (edge.external) packages.add(edge.path)
                else if (!seen.has(edge.path)) {
                    seen.add(edge.path)
                    queue.push(edge.path)
                }
            }
        }
        return [...packages].sort()
    }

    // The SDK of each choice a deployment makes: never loaded until it makes it.
    const CHOSEN =
        /^(pg|posthog-node|@aws-sdk\/client-rds-data|@anthropic-ai\/sdk|mailgun\.js|@aws-sdk\/client-codebuild|@aws-sdk\/client-s3|@aws-sdk\/s3-request-presigner|@aws-sdk\/s3-presigned-post)(\/|$)/

    it('include none that a choice brings', async () => {
        const packages = await staticPackages('index.ts')
        expect(packages.some((name) => name.startsWith('@clerk/'))).toBe(true) // the walk saw the auth adapter
        expect(packages.filter((name) => CHOSEN.test(name))).toEqual([])
    })

    it('and the Data API transport, once chosen, loads no pg', async () => {
        const packages = await staticPackages('db-data-api.ts')
        expect(packages).toContain('@aws-sdk/client-rds-data')
        expect(packages.filter((name) => /^pg(\/|$)/.test(name))).toEqual([])
    })
})
