import type { ESLint } from 'eslint'

export interface CheckFencesOptions {
    /** The app's directory. */
    appDir: string
    /** The ESLint class to probe with; by default, the `eslint` the app's directory resolves. */
    ESLint?: typeof ESLint
}

export interface CheckFencesResult {
    /** One line per fence the app's composed config has lost; empty when every fence holds. */
    problems: string[]
    /** How many of the app's source files had their effective config compared with the preset's. */
    files: number
    /** How many virtual files were linted: the fence probes, one per entry of the app's own vendors, and two per lint-exceptions.mjs entry. */
    probes: number
    /**
     * True when the composed config holds no fence on any file the preset lints: the directory is not linted with the
     * preset at all (a workspace member outside the root's `configs.package` glob), which one line can say.
     */
    unfenced: boolean
    /** Those of `problems` that say only that the preset is not composed over a file: what `unfenced` sums up. */
    notComposed: string[]
}

/** Probe an app's composed lint config against `configs.app({ root: appDir })`. */
export function checkFences(options: CheckFencesOptions): Promise<CheckFencesResult>

export interface CheckPackageFencesOptions {
    /** The workspace package's directory. */
    packageDir: string
    /** The ESLint class to probe with; by default, the `eslint` the package's directory resolves. */
    ESLint?: typeof ESLint
}

/**
 * Probe the config that lints a workspace package of the adopter's own against `configs.package({ root: packageDir })`,
 * and fail an entry (`main`, `exports`) that lands in the package's build output when it holds no source the preset
 * fences.
 */
export function checkPackageFences(options: CheckPackageFencesOptions): Promise<CheckFencesResult>

/** The code files a package's manifest sends an importer to (`main`, `module`, `browser`, `exports` but its types). */
export function packageEntries(manifest: Record<string, unknown>): { field: string; target: string }[]
