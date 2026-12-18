import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * SSSB's public surface is `packages/kit/package.json`'s `exports` map (ADR-0012), and the
 * `sssb/public-surface` rule (@sssb/eslint-plugin) reads that map to fail any
 * `@sssb/kit/<subpath>` import it does not publish. That makes the map load-bearing, and two ways of
 * breaking it are invisible to every other gate:
 *
 * - a target that no longer exists. The lint rule matches on KEYS, so deleting or renaming a
 *   published module leaves an entry that points at nothing and still lets the import pass lint.
 * - a pattern or folder key. `"./*": "./src/*.ts"` is what the map used to be, and re-adding it would
 *   publish every module in the package again while every check in the repo stayed green — the exact regression
 *   this surface exists to prevent, and the one nothing else can see.
 */
// Resolved from the repo root (vitest's cwd): this test is about this repository's package, and is never shipped.
const packageDir = path.resolve(process.cwd(), 'packages/kit')
const exportsMap = JSON.parse(readFileSync(path.join(packageDir, 'package.json'), 'utf8')).exports as Record<
    string,
    string | string[] | null
>

// A target under `./dist/` is a COMPILED entry (`./testing/e2e`, ADR-0014 part 2), built from `./src/<same path>.ts`
// by `scripts/build-testing-e2e.mjs` only when the package is packed. Nothing in this repo resolves it (the
// aliases go to source), so here the module a key publishes is that source; pack and consume loads the compiled
// file from the tarball.
const sourceOf = (file: string): string => file.replace(/^\.\/dist\/(.+)\.js$/, './src/$1.ts')
const targetsFor = (target: string | string[] | null): string[] =>
    (target === null ? [] : Array.isArray(target) ? target : [target]).map(sourceOf)

describe('SSSB public surface', () => {
    it('publishes only targets that exist', () => {
        const missing = Object.entries(exportsMap).flatMap(([key, target]) =>
            targetsFor(target)
                .filter((file) => !file.includes('*') && !existsSync(path.join(packageDir, file)))
                .map((file) => `${key} -> ${file}`),
        )
        expect(missing).toEqual([])
    })

    it('publishes no test or story file', () => {
        const leaked = Object.entries(exportsMap)
            .filter(([, target]) => targetsFor(target).some((file) => /\.(test|stories)\.tsx?$/.test(file)))
            .map(([key]) => key)
        expect(leaked).toEqual([])
    })

    it('has no pattern or folder key, which would publish modules it does not name', () => {
        // `./*` re-exports the whole tree, and even a scoped `./adapters/*` or a folder key (`./adapters/`) publishes
        // every module under it, internals included. Each published module has a key of its own. A pattern that is truly
        // bounded (a set of data files) changes this test deliberately, with the reason.
        const patterns = Object.keys(exportsMap).filter((key) => key.includes('*') || key.endsWith('/'))
        expect(patterns).toEqual([])
    })

    it('has only a path, a list of paths or null as a target', () => {
        // A conditions object (`{ "import": … }`) is not read by the checks here, so it would pass them unread.
        const other = Object.entries(exportsMap)
            .filter(([, target]) => !(target === null || typeof target === 'string' || Array.isArray(target)))
            .map(([key]) => key)
        expect(other).toEqual([])
    })

    /**
     * A key publishes the file it names: `./ports/db` publishes `src/ports/db.ts` (or `.tsx`), a directory's key its
     * `index.ts`, a data file's key itself (`./i18n/messages/en.json`), and a compiled entry the source it is built from.
     * So an internal module cannot be published under another module's name, and with no pattern or folder key (above) no module
     * the map does not name by its own path is reachable through the package. Computed from the map, never compared
     * with a number in prose: the surface's size was written by hand in the docs and held by tests here, and two
     * branches that each added a module merged into a count that was wrong (safeinsights/sssb#967). Count the map when
     * you need the number.
     */
    it('publishes under each key the file the key names', () => {
        // The file a resolver picks for the key's path, in its order: the path itself (a data file), then `.ts`, `.tsx`,
        // `/index.ts`, `/index.tsx`. Not any of them: with both `src/a.ts` and `src/a/index.ts`, a key `./a` must
        // publish `src/a.ts`, which is what this repository's own `@sssb/kit/*` alias resolves to.
        const isFile = (file: string) =>
            existsSync(path.join(packageDir, file)) && statSync(path.join(packageDir, file)).isFile()
        const named = (key: string): string | undefined => {
            const stem = key === '.' ? './src/index' : `./src/${key.slice(2)}`
            return [stem, `${stem}.ts`, `${stem}.tsx`, `${stem}/index.ts`, `${stem}/index.tsx`].find(isFile)
        }
        const misnamed = Object.entries(exportsMap)
            .filter(([key]) => key !== './package.json')
            .flatMap(([key, target]) =>
                targetsFor(target)
                    .filter((file) => file !== named(key))
                    .map((file) => `${key} -> ${file} (the key names ${named(key) ?? 'no file'})`),
            )
        expect(misnamed).toEqual([])
    })
})
