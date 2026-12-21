import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { makeTestTmpDir } from '../../testing/tmp-dir'
import { dataDirPostgresMajor, openPglite, PgliteEngineMismatchError, pgliteReady } from './pglite-dialect'
import { pgliteTemplate, setPgliteTemplate, type PgliteTemplateLoader } from './pglite-template'

/**
 * The test run's pglite template (./pglite-template.ts, safeinsights/sssb#1111): this project's setup sets one, every
 * pglite that opens on nothing loads it, and it is this project's PostgreSQL major. pglite-engine.test.ts proves the
 * same of a pglite that runs its own `initdb`.
 */

const expectedMajor = Number(process.env['PGLITE_POSTGRES_MAJOR'])

/**
 * A loader in place of the setup's, counting the times a pglite asked for it, whose dump is the setup's with one table
 * added, `sentinel`: a pglite that holds it loaded the dump, where one that ran `initdb` would not.
 */
async function counted(): Promise<{ asked: () => number }> {
    const marked = openPglite()
    await marked.query('CREATE TABLE sentinel (id int)')
    const dump = await marked.dumpDataDir('none')
    await marked.close()
    let asked = 0
    setPgliteTemplate(() => {
        asked++
        return dump
    })
    return { asked: () => asked }
}

async function holdsSentinel(client: ReturnType<typeof openPglite>): Promise<boolean> {
    const { rows } = await client.query<{ found: string | null }>("SELECT to_regclass('sentinel')::text AS found")
    return rows[0]!.found === 'sentinel'
}

const setUp: PgliteTemplateLoader | undefined = (() => {
    const blob = pgliteTemplate()
    return blob === undefined ? undefined : () => blob
})()

afterEach(() => setPgliteTemplate(setUp))

async function majorOf(client: ReturnType<typeof openPglite>): Promise<number> {
    const { rows } = await client.query<{ server_version_num: string }>('SHOW server_version_num')
    return Math.floor(Number(rows[0]!.server_version_num) / 10_000)
}

describe("the test run's pglite template", () => {
    it("is set by this project's setup, and is this project's PostgreSQL major", async () => {
        const fromSetup = openPglite()
        try {
            expect(await majorOf(fromSetup)).toBe(expectedMajor)
        } finally {
            await fromSetup.close()
        }
        expect(
            setUp,
            "no template was set: are tests/pglite-template.global.ts and .setup.ts still this project's?",
        ).toBeDefined()
        expect(Number.isInteger(expectedMajor)).toBe(true)
        const { asked } = await counted()
        const client = openPglite()
        try {
            await client.waitReady
            expect(asked()).toBe(1)
            expect(await holdsSentinel(client)).toBe(true)
            expect(await majorOf(client)).toBe(expectedMajor)
        } finally {
            await client.close()
        }
    })

    it('makes an empty directory a world of the installed major that keeps what is written to it', async () => {
        const dir = path.join(makeTestTmpDir('pglite-template-'), 'pglite')
        mkdirSync(dir)
        const { asked } = await counted()
        const first = openPglite(dir)
        await pgliteReady(first, dir)
        expect(await holdsSentinel(first)).toBe(true)
        await first.query('CREATE TABLE kept (id int)')
        await first.close()
        expect(asked()).toBe(1)
        expect(dataDirPostgresMajor(dir)).toBe(expectedMajor)
        // Opened again, it holds a database: it opens as it is, and the template is not asked for.
        const again = openPglite(dir)
        try {
            await pgliteReady(again, dir)
            expect(asked()).toBe(1)
            const { rows } = await again.query<{ found: string | null }>("SELECT to_regclass('kept')::text AS found")
            expect(rows[0]!.found).toBe('kept')
        } finally {
            await again.close()
        }
    })

    it("leaves a directory with anything in it as it is: another major's world still says so", async () => {
        const dir = path.join(makeTestTmpDir('pglite-template-'), 'pglite')
        mkdirSync(dir)
        writeFileSync(path.join(dir, 'PG_VERSION'), `${expectedMajor - 1}\n`)
        const { asked } = await counted()
        const failure = await pgliteReady(openPglite(dir), dir).then(
            () => null,
            (error: unknown) => error,
        )
        expect(asked()).toBe(0)
        expect(failure).toBeInstanceOf(PgliteEngineMismatchError)
    })

    it("opens a caller's own dump over the template", async () => {
        const source = openPglite()
        await source.query('CREATE TABLE own (id int)')
        const dump = await source.dumpDataDir('none')
        await source.close()
        const { asked } = await counted()
        const copy = openPglite(undefined, { loadDataDir: dump })
        try {
            const { rows } = await copy.query<{ found: string | null }>("SELECT to_regclass('own')::text AS found")
            expect(rows[0]!.found).toBe('own')
            expect(await holdsSentinel(copy)).toBe(false)
            expect(asked()).toBe(0)
        } finally {
            await copy.close()
        }
    })

    it('runs initdb where none is set', async () => {
        setPgliteTemplate(undefined)
        expect(pgliteTemplate()).toBeUndefined()
        const client = openPglite()
        try {
            expect(await majorOf(client)).toBe(expectedMajor)
        } finally {
            await client.close()
        }
    })
})
