/**
 * A TEMPLATE DATA DIRECTORY for pglite, for test runs (safeinsights/sssb#1111). A pglite opened on nothing, in memory or
 * on an empty directory, runs `initdb` first: half a second alone, four under coverage, and twenty on a busy machine,
 * paid by the first test of every file that uses the simulated database. One that loads a dump of a directory
 * `initdb` has already written starts in a tenth of that, with the same engine and options.
 *
 * Nothing in SSSB sets one but its own Vitest setup (the repository's `tests/pglite-template.setup.ts`, which sets the symbol below itself, from the dump its
 * `tests/pglite-template.global.ts` writes once per run and per project, with that project's pglite), so a dev server,
 * a deployment and an adopter's tests open pglite as they always did. `openPglite` (./pglite-dialect.ts) loads the
 * template only where it would otherwise run `initdb`: in memory, or on a directory that is missing or empty. A
 * directory with anything in it (a world, a snapshot's copy, another major's) is opened as it is, and a caller's own
 * `loadDataDir` wins.
 *
 * The loader lives on `globalThis` under a registered symbol, not in this module, so a test that resets its modules
 * (`vi.resetModules()`) and imports the dialect again still finds it. It imports nothing, so a setup file that sets it
 * loads no pglite.
 */

/** Reads the template's dump (pglite's `dumpDataDir`), or answers undefined to open with `initdb` after all. */
export type PgliteTemplateLoader = () => Blob | undefined

const KEY = Symbol.for('sssb.pgliteTemplate')
const store = globalThis as { [KEY]?: PgliteTemplateLoader }

/** Sets (or, with undefined, clears) the template every later `openPglite` on nothing loads. Test setup only. */
export function setPgliteTemplate(loader: PgliteTemplateLoader | undefined): void {
    if (loader === undefined) delete store[KEY]
    else store[KEY] = loader
}

/** The template's dump, when a test run set one. */
export function pgliteTemplate(): Blob | undefined {
    return store[KEY]?.()
}
