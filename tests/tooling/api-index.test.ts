import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * `@sssb/kit`'s API index (packages/kit/src/api-index.md, safeinsights/sssb#854) is generated from the exports map and
 * the modules' JSDoc by packages/kit/scripts/api-index.mjs. It ships, so a stale one tells an adopter's agent the wrong
 * surface: the check fails, naming the subpaths that differ, until `pnpm api-index` rewrites it.
 */
const REPO = path.resolve(__dirname, '../..')

describe("@sssb/kit's API index", () => {
    it('is what the script would write', () => {
        const run = spawnSync(process.execPath, ['packages/kit/scripts/api-index.mjs', '--check'], {
            cwd: REPO,
            encoding: 'utf8',
        })
        expect(run.status, `run \`pnpm api-index\`\n${run.stderr}`).toBe(0)
    })
})
