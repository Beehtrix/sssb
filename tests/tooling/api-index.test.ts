import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { makeTestTmpDir } from '../support/tmp-dir'

/**
 * `@sssb/kit`'s API index (`dist/api-index.md`, safeinsights/sssb#854) is built from the exports map and the modules'
 * JSDoc by packages/kit/scripts/api-index.mjs when the package is packed (its `prepack`), and never committed. This
 * builds one into a scratch directory and reads it: a section per published subpath, and the names a module exports.
 */
const REPO = path.resolve(__dirname, '../..')
const kitManifest = JSON.parse(readFileSync(path.join(REPO, 'packages/kit/package.json'), 'utf8')) as {
    exports: Record<string, unknown>
    scripts: Record<string, string>
}

function buildIndex(): string {
    const out = path.join(makeTestTmpDir('api-index-'), 'api-index.md')
    const run = spawnSync(process.execPath, ['packages/kit/scripts/api-index.mjs', '--out', out], {
        cwd: REPO,
        encoding: 'utf8',
    })
    expect(run.status, run.stderr).toBe(0)
    return readFileSync(out, 'utf8')
}

describe("@sssb/kit's API index", () => {
    const index = buildIndex()

    it('has one section per published subpath, and none for anything else', () => {
        const subpaths = Object.keys(kitManifest.exports)
            .filter((key) => key !== '.' && key !== './package.json')
            .map((key) => `@sssb/kit/${key.slice(2)}`)
            .sort()
        const sections = [...index.matchAll(/^## `([^`]+)`$/gm)].map((match) => match[1]).sort()
        expect(sections).toEqual(subpaths)
    })

    /** The lines of one subpath's section. */
    const section = (subpath: string) =>
        index
            .split('\n## ')
            .find((part) => part.startsWith(`\`@sssb/kit/${subpath}\``))
            ?.split('\n') ?? []

    it("lists a module's exports with the first sentence of their JSDoc", () => {
        expect(section('authz/authorize')).toContainEqual(expect.stringMatching(/^- `authorize` \(function\): \S/))
    })

    it('follows `export *`, and describes a name a module imports and exports again from where it was declared', () => {
        expect(section('core/webhook-signing')).toContainEqual(
            expect.stringMatching(/^- `hmacSha256Hex` \(function\): \S/),
        )
        // `import type { EnrolledFactor } ...; export type { EnrolledFactor }`: a type, never a const.
        expect(section('ports/second-factor')).toContainEqual(expect.stringMatching(/^- `EnrolledFactor` \(type\): \S/))
    })

    it('describes the built subpath from its source, and a data file by what it is', () => {
        expect(section('testing/e2e').join('\n')).toMatch(/Built to/)
        expect(section('guide.md').join('\n')).toMatch(/Markdown document/)
    })

    it('keeps text inside code spans as written, so a grep for it finds it', () => {
        expect(index).toContain('`erased:<uuid>`')
    })

    it('is built when the package is packed, into dist/, which ships, and a failure stops the pack', () => {
        expect(kitManifest.scripts['prepack']).toMatch(/&& node scripts\/api-index\.mjs$/)
    })
})
