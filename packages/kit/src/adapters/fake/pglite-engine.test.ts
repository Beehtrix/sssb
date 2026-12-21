import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { makeTestTmpDir } from '../../testing/tmp-dir'
import {
    assertSnapshotEngine,
    dataDirPostgresMajor,
    installedPostgresMajor,
    openPglite,
    PgliteEngineMismatchError,
    pgliteReady,
} from './pglite-dialect'
import { setPgliteTemplate } from './pglite-template'

// What this file proves is about a pglite that runs its own `initdb`, so it opens none from the test run's template
// (./pglite-template.ts; pglite-template.test.ts proves that path).
setPgliteTemplate(undefined)

/**
 * A data directory written by another PostgreSQL major than the installed pglite runs (safeinsights/sssb#328): the
 * world's open says so, with both majors and the fix, in place of pglite's "failed to initialize properly", and a
 * snapshot restore refuses one before it touches the live world. A stub directory, one holding only a `PG_VERSION`,
 * stands in for a world another pglite wrote: pglite fails on it as it fails on a real one.
 */

/** A directory holding nothing but a `PG_VERSION` naming `major`. */
function stubDataDir(major: string): string {
    const dir = path.join(makeTestTmpDir('pglite-engine-'), 'pglite')
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, 'PG_VERSION'), `${major}\n`)
    return dir
}

describe('a pglite data directory and the installed engine', () => {
    // The project names the major its pglite runs (the repository's vitest.config.ts): 19 for the `kit` project, 18 for
    // `kit-pglite-0.5`, so the second proves it runs the floor of the peer range and not the repository's pglite.
    const expectedMajor = process.env['PGLITE_POSTGRES_MAJOR']
    it.runIf(expectedMajor !== undefined)('runs the PostgreSQL major its project names', async () => {
        expect(await installedPostgresMajor()).toBe(Number(expectedMajor))
    })

    it("reads the directory's PostgreSQL major from its PG_VERSION, and none from a directory without one", () => {
        expect(dataDirPostgresMajor(stubDataDir('17'))).toBe(17)
        expect(dataDirPostgresMajor(stubDataDir('not a version'))).toBeNull()
        expect(dataDirPostgresMajor(makeTestTmpDir('pglite-engine-'))).toBeNull()
    })

    it('stops on a directory another PostgreSQL major wrote, naming the directory, both majors and the fix', async () => {
        const installed = await installedPostgresMajor()
        const written = installed - 1
        const dir = stubDataDir(String(written))
        const client = openPglite(dir)
        const failure = await pgliteReady(client, dir).then(
            () => null,
            (error: unknown) => error,
        )
        expect(failure).toBeInstanceOf(PgliteEngineMismatchError)
        const message = (failure as Error).message
        expect(message).toContain(dir)
        expect(message).toContain(`written by PostgreSQL ${written}`)
        expect(message).toContain(`runs PostgreSQL ${installed}`)
        expect(message).toContain("Delete that directory (or the app's whole .data directory)")
        expect(message).toContain("reset the world from the Simulator's Snapshots tab")
        // Nothing was written: the directory is still the other engine's.
        expect(readFileSync(path.join(dir, 'PG_VERSION'), 'utf8')).toBe(`${written}\n`)
    })

    it("passes pglite's own failure through when the majors agree", async () => {
        const installed = await installedPostgresMajor()
        const dir = stubDataDir(String(installed))
        const failure = await pgliteReady(openPglite(dir), dir).then(
            () => null,
            (error: unknown) => error,
        )
        expect(failure).toBeInstanceOf(Error)
        expect(failure).not.toBeInstanceOf(PgliteEngineMismatchError)
    })

    it('opens a new world, and the world it wrote is the installed major', async () => {
        const dir = path.join(makeTestTmpDir('pglite-engine-'), 'pglite')
        const client = openPglite(dir)
        try {
            await pgliteReady(client, dir)
            expect(dataDirPostgresMajor(dir)).toBe(await installedPostgresMajor())
        } finally {
            await client.close()
        }
    })

    it("refuses a snapshot another major wrote, and lets one through that holds no database or the installed major's", async () => {
        const installed = await installedPostgresMajor()
        const other = stubDataDir(String(installed + 1))
        await expect(assertSnapshotEngine(other)).rejects.toThrow(
            `written by PostgreSQL ${installed + 1}, and the installed @electric-sql/pglite runs PostgreSQL ${installed}`,
        )
        await expect(assertSnapshotEngine(other)).rejects.toThrow('The live world is unchanged.')
        await expect(assertSnapshotEngine(stubDataDir(String(installed)))).resolves.toBeUndefined()
        await expect(assertSnapshotEngine(makeTestTmpDir('pglite-engine-'))).resolves.toBeUndefined()
    })
})
