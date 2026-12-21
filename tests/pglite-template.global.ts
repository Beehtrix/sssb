import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { TMP_DIR_MARKER_SUFFIX } from '../packages/tools/src/testing/tmp-dir-marker.js'
import type { TestProject } from 'vitest/node'

declare module 'vitest' {
    export interface ProvidedContext {
        /** The file holding this project's pglite template, a dump of a data directory `initdb` wrote. */
        pgliteTemplate: string
    }
}

/**
 * THE PGLITE TEMPLATE, once per run and per project (safeinsights/sssb#1111): one pglite opened on nothing, so one
 * `initdb`, dumped to a file each test file's setup (./pglite-template.setup.ts) hands to `openPglite`
 * (packages/kit/src/adapters/fake/pglite-template.ts). Every other pglite of the run that opens on nothing loads it.
 *
 * Built afresh on every run, never cached between runs: a template from another pglite version, or another major,
 * cannot outlive the run that made it. A project's global setup resolves its imports through that project's aliases
 * (its `@electric-sql/pglite` included), so `kit-pglite-0.5` builds a PostgreSQL 18 template with pglite 0.5, and every
 * other project a 19 one with 0.6 (packages/kit/src/adapters/fake/pglite-template.test.ts holds the kit's two projects'
 * templates to their majors).
 *
 * The directory is a scratch directory with the marker `makeTestTmpDir` writes beside its own
 * (`packages/tools/src/testing/tmp-dir-marker.js`), so `sssb check-tmpdir-leak` reports it if the teardown below did not
 * run.
 */
export default async function setup(project: TestProject): Promise<(() => void) | undefined> {
    // `vitest list` (which `sssb doctor` runs for every app) runs a project's global setup too, and opens no pglite:
    // no template for it, and no scratch directory a killed listing could leave behind.
    if (process.argv.slice(2).includes('list')) return undefined
    const dir = mkdtempSync(path.join(tmpdir(), 'sssb-pglite-template-'))
    writeFileSync(dir + TMP_DIR_MARKER_SUFFIX, '')
    const remove = () => {
        rmSync(dir, { recursive: true, force: true })
        rmSync(dir + TMP_DIR_MARKER_SUFFIX, { force: true })
    }
    try {
        // pglite itself, not the kit's `openPglite`: what that adds (its value parsers) is no part of a data directory.
        const { PGlite } = await import('@electric-sql/pglite')
        const client = new PGlite()
        try {
            await client.waitReady
            const file = path.join(dir, 'template.tar')
            writeFileSync(file, Buffer.from(await (await client.dumpDataDir('none')).arrayBuffer()))
            project.provide('pgliteTemplate', file)
        } finally {
            await client.close()
        }
    } catch (error) {
        remove()
        throw error
    }
    return remove
}
