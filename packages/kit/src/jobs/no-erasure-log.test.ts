import path from 'node:path'
import { describe, expect, it } from 'vitest'
import type { JobHandler } from '../ports/jobs'

/**
 * A job handler never reads or writes the erasure log (safeinsights/sssb#405), which is why a CodeBuild job build boots
 * without its key (`isJobBuild`, ../service-auth/job-completion.ts): the log is the server's alone, written by an
 * erasure's first pass and read by the tick's replay and the operators' lookup, all in the scheduled tick or a route.
 * Pinned two ways: a handler's context holds no erasure log, and nothing SSSB runs a job through (the runner that claims
 * and runs a job, SSSB's own job kinds, the real runners' modules, and the fixture's handlers as the seam registers them)
 * reaches the log, the personal-data service that writes it, the tick that replays it, or the adapter registry that
 * exports it. An app's own handler could still import the registry's `erasureLog`; in a build, its key's reader rejects.
 * Read from esbuild's own account of what it bundled, as ../adapters/real/index.test.ts reads the preflight's.
 */
describe('no job path reaches the erasure log', () => {
    it("a handler's context holds none", () => {
        type Context = Parameters<JobHandler>[1]
        const holdsNone: 'erasureLog' extends keyof Context ? false : true = true
        const holdsNoKey: 'erasureLogKey' extends keyof Context ? false : true = true
        expect([holdsNone, holdsNoKey]).toEqual([true, true])
    })

    it('nothing a job runs through reaches it', async () => {
        const { build } = await import('esbuild')
        const here = import.meta.dirname
        const result = await build({
            entryPoints: [
                path.join(here, 'run-in-process.ts'),
                path.join(here, 'digest-email.ts'),
                path.join(here, '../adapters/real/jobs.ts'),
                path.join(here, '../adapters/real/jobs-in-process.ts'),
            ],
            bundle: true,
            write: false,
            outdir: 'out',
            platform: 'node',
            format: 'esm',
            metafile: true,
            logLevel: 'silent',
            packages: 'external',
            alias: {
                '@sssb/app-config': path.resolve(here, '../../test-fixture/app-config'),
                '@sssb/kit': path.resolve(here, '..'),
            },
        })
        const reached = Object.keys(result.metafile.inputs)
        // The walk saw the runner and the seam's handlers, so an empty answer below is not an empty walk.
        expect(reached.some((file) => /jobs[\\/]run-in-process\.ts$/.test(file))).toBe(true)
        expect(reached.some((file) => /test-fixture[\\/]app-config[\\/]jobs\.ts$/.test(file))).toBe(true)
        expect(
            reached.filter((file) =>
                /server-lib[\\/](erasure-log|personal-data[^\\/]*|scheduled-tick)\.ts$|adapters[\\/]index\.ts$/.test(
                    file,
                ),
            ),
        ).toEqual([])
    })
})
