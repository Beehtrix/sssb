import type { MantineThemeOverride } from '@mantine/core'
import type { OrgIdSources } from './org-id-sources'

/** What every unit check is handed: the app it is checking. */
export interface CheckContext {
    /** The app's directory: the one holding its `package.json`, `src/app`, `src/app-config` and `messages/`. */
    appDir: string
    /** What the checks hand the app's hooks as `context.app`, when the app passes it (`ConformanceOptions.appContext`). */
    appContext?: { readonly value: unknown }
    /**
     * What the `audit-seam` check judges as the server-only seam's `auditListSubject` when that seam does not load, when
     * the app passes it (`ConformanceOptions.auditListSubject`).
     */
    auditListSubject?: { readonly value: unknown }
    /** The app's theme functions and its own variants, when it passes them (`ConformanceOptions.themeFunctions`). */
    theme?: { readonly functions?: MantineThemeOverride; readonly variants?: readonly string[] }
    /** The modules the `org-id-sources` check passes, each with its reason (`ConformanceOptions.orgIdSources`). */
    orgIdSources?: OrgIdSources
}

/**
 * One check's implementation: a body per test, under exactly the names `checks.json` gives it (the suite refuses to
 * register a check whose names differ), and an optional `setup` the suite runs while the file is collected, inside
 * the check's `describe`, before any test of the file runs. `C` is what the runner hands each test: the unit suite's
 * `CheckContext`, or the contract runner's server.
 */
export interface CheckImpl<C = CheckContext> {
    setup?: (context: C) => void
    /** Per-test timeouts, by test name, for the ones that migrate a database. */
    timeouts?: Readonly<Record<string, number>>
    tests: Readonly<Record<string, (context: C) => unknown>>
}
