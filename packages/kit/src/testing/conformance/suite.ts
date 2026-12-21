import type { MantineThemeOverride } from '@mantine/core'
import { existsSync, realpathSync } from 'node:fs'
import type { AppContext } from '../../core/app-context'
import type { ServerAuditListSubjectOf } from '../../core/audit-list'
import path from 'node:path'
import { expect } from 'vitest'
import { auditSeam } from './audit-seam'
import { realAuthProvider } from './auth-provider'
import { simulatedOnlyCheck } from './simulated-only'
import { secondFactorPage } from './second-factor-page'
import { authzMutations } from './authz'
import { appRolesCheck, migrationOrder, rlsPglite } from './db'
import { demoPresets } from './demo-presets'
import { i18nParity, i18nPartition } from './i18n'
import { jobSchedulesCheck } from './job-schedules'
import { llmStreamFailure } from './llm-stream-failure'
import { notificationCopyCheck } from './notification-copy'
import { orgIdSources, type OrgIdSources } from './org-id-sources'
import { personalDataCheck } from './personal-data'
import { personalTokensCheck } from './personal-tokens'
import { checkOptOut, registerChecks } from './register'
import { seamMap } from './seam-map'
import { themeContrast } from './theme-contrast'
import { themeProvider } from './theme-provider'
import { simulatedPorts } from './simulated-ports'
import { smsChannel } from './sms-channel'
import { themeTokens } from './theme-tokens'
import { webhookEndpointsCheck } from './webhook-endpoints'
import type { CheckContext, CheckImpl } from './types'
import { registerTestTmpDirCleanup } from '../tmp-dir'

/**
 * THE CONFORMANCE SUITE (ADR-0014 part 3, step P5): the framework's checks that must hold for EVERY app, run
 * against the app's own seam from the app's own tree. Each app carries `src/sssb.conformance.test.ts`, which calls
 *
 *     conformanceSuite({ appDir: path.resolve(import.meta.dirname, '..'), optOut: {} })
 *
 * and nothing else. A file in the app's tree is what makes it run by default: an `include` of a file under
 * `node_modules` never runs (Vitest's default `exclude` drops it, and an app extending that exclude drops it again).
 *
 * WHAT IT REGISTERS is fixed by `../checks.json` (exported as `@sssb/kit/testing/checks.json`, which `sssb doctor`
 * reads without loading the kit): its `unit` checks, each a `describe('[sssb:<id>] <title>')` holding exactly the
 * named `it`s. The registration, the opt-outs (`optOut: { '<id>': '<why>' }`, refused while the file is collected
 * when the id is unknown or the reason empty, and listed as `[sssb:opt-out:<id>] <why>`) and the skip guard (the run
 * fails if a check that is not opted out did not run) are ./register.ts's, which the contract runner
 * (`@sssb/kit/testing/contract`) shares.
 */

/** The unit checks' implementations, by id. The contract checks are `@sssb/kit/testing/contract`'s. */
const IMPLEMENTATIONS: Readonly<Record<string, CheckImpl>> = {
    'authz-mutations': authzMutations,
    'real-auth-provider': realAuthProvider,
    'second-factor-page': secondFactorPage,
    'simulated-only': simulatedOnlyCheck,
    'theme-tokens': themeTokens,
    'simulated-ports': simulatedPorts,
    'personal-tokens': personalTokensCheck,
    'theme-contrast': themeContrast,
    'theme-provider': themeProvider,
    'i18n-partition': i18nPartition,
    'i18n-parity': i18nParity,
    'notification-copy': notificationCopyCheck,
    'sms-channel': smsChannel,
    'webhook-endpoints': webhookEndpointsCheck,
    'rls-pglite': rlsPglite,
    'migration-order': migrationOrder,
    'app-roles': appRolesCheck,
    'demo-presets': demoPresets,
    'seam-map': seamMap,
    'llm-stream-failure': llmStreamFailure,
    'personal-data': personalDataCheck,
    'audit-seam': auditSeam,
    'job-schedules': jobSchedulesCheck,
    'org-id-sources': orgIdSources,
}

export interface ConformanceOptions {
    /** The app's directory (the one holding its `package.json` and `src/`), absolute or relative to the working directory. */
    appDir: string
    /** Checks this app leaves out, each with the reason: `{ '<check id>': '<why>' }`. */
    optOut?: Readonly<Record<string, string>>
    /**
     * The least time, in milliseconds, given to each test of a check that sets its own timeout (`rls-pglite`, `migration-order`,
     * `app-roles`, `personal-data`, `demo-presets`); every other check keeps your Vitest
     * `testTimeout`, which you raise in your Vitest config. Raise this where those time out on a slow or loaded machine,
     * rather than opting a check out: `timeoutMs: 180_000`.
     */
    timeoutMs?: number
    /**
     * What the `personal-data` check hands the app's hooks as `context.app`, in place of the server-only seam's
     * `appContext` (`src/app-config/server.ts`). That seam imports your registry, which imports SSSB's, and so
     * `server-only`, which refuses to load under Vitest: without this option the check's hooks get no `context.app`.
     * Pass your fakes, `appContext: { crm: fakeCrm }`, where a hook of yours reads it.
     */
    appContext?: AppContext
    /**
     * What the `audit-seam` check judges as the server-only seam's `auditListSubject` (`src/app-config/server.ts`,
     * `ServerAuditListSubjectOf` from `@sssb/kit/core/audit-list`) when that seam does not load under Vitest, as an
     * app's that imports its registry, and so `server-only`, does not. Pass the same function, over your fakes:
     * `auditListSubject: (user) => deskSubjectFor(user, fakeDesks)`. Without it, a seam that does not load and whose
     * source exports `auditListSubject` fails the check (opt the check out with a reason instead); one whose source does
     * not name it leaves the audit seam's `auditListSubject` to be judged alone. A seam that loads is judged as it is, and this is not read.
     */
    auditListSubject?: ServerAuditListSubjectOf
    /**
     * The parts of the app's theme that are functions or class maps, as it hands them to `ThemeProvider` and `DemoShell`
     * (`themeFunctions`): the `theme-contrast` check merges them into every theme it judges and asks their
     * `variantColorResolver` for Mantine's variants.
     */
    themeFunctions?: MantineThemeOverride
    /** The app's own variants, which the `theme-contrast` check asks the resolver for in every colour, at 4.5:1. */
    themeVariants?: readonly string[]
    /**
     * The modules the `org-id-sources` check passes, by their path relative to the app, then by the kind of finding it
     * excuses there (`own-query`, `cross-request-cache`, `module-state`), each with its reason: a module you know hands
     * `authorize` no org or tenant id of its own (a join for another org's name, a cache of something else).
     * `{ 'src/domain/db/reports.ts': { 'own-query': 'joins organizations for the name only; the org id comes from orgIdForSlug' } }`.
     * A kind the entry does not name still fails in that module, and an entry with no reason, or for a kind the check
     * finds none of there, fails the check.
     */
    orgIdSources?: OrgIdSources
}

/** The nearest directory at or above `file` that holds a package.json, or null. */
function packageDirOf(file: string): string | null {
    for (let dir = path.dirname(file); ; dir = path.dirname(dir)) {
        if (existsSync(path.join(dir, 'package.json'))) return dir
        if (path.dirname(dir) === dir) return null
    }
}

const realOrNull = (dir: string) => {
    try {
        // The native call: on a case-insensitive file system it answers the name as stored, where the JS one keeps
        // the caller's casing, so `/apps/Starter` and `/apps/starter` would compare unequal.
        return realpathSync.native(dir)
    } catch {
        return null
    }
}

/**
 * Why `appDir` is not the app whose suite file `testPath` is, or null when it is. The app is the nearest directory at
 * or above the test file that holds a package.json; both sides are compared by native real path, so `..`, symbolic
 * links and (on a case-insensitive file system) letter case do not matter. A suite file in one app pointed at another would otherwise run every file-reading check over the
 * other app's files and pass.
 */
export function appDirMismatch(appDir: string, testPath: string): string | null {
    const own = packageDirOf(realOrNull(testPath) ?? testPath)
    const given = realOrNull(path.resolve(appDir))
    const ownReal = own === null ? null : realOrNull(own)
    if (given !== null && ownReal !== null && given === ownReal) return null
    return (
        `conformanceSuite: appDir is ${path.resolve(appDir)}, but the suite file ${testPath} belongs to ` +
        `${own ?? 'no package (no package.json above it)'}; appDir must be the directory of the app that runs it`
    )
}

/** Registers the conformance suite in the calling test file. Call it once, at the file's top level. */
export function conformanceSuite(options: ConformanceOptions): void {
    // Only the published options are read: anything else an app passes is ignored, so nothing it writes can turn
    // the appDir check below off.
    registerConformanceSuite({
        appDir: options.appDir,
        ...(options.optOut ? { optOut: options.optOut } : {}),
        ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
        ...('appContext' in options ? { appContext: options.appContext } : {}),
        ...(options.auditListSubject === undefined ? {} : { auditListSubject: options.auditListSubject }),
        ...(options.themeFunctions ? { themeFunctions: options.themeFunctions } : {}),
        ...(options.themeVariants ? { themeVariants: options.themeVariants } : {}),
        ...(options.orgIdSources === undefined ? {} : { orgIdSources: options.orgIdSources }),
    })
}

/**
 * SSSB's own entry, not a published subpath (`@sssb/kit/testing` exports `conformanceSuite` only): the suite with
 * `appDirOutsideCaller`, the reason `appDir` is not the calling test file's package. The kit runs the suite against
 * its fixture, `packages/kit/test-fixture`, from a test file in `packages/kit`; an app never has a reason to.
 */
export function registerConformanceSuite(options: ConformanceOptions & { appDirOutsideCaller?: string }): void {
    const optOut = options.optOut ?? {}
    checkOptOut('conformanceSuite', 'unit', optOut)
    const timeoutMs = options.timeoutMs
    // Node fires a timer longer than 2^31 - 1 ms at once, so a "practically none" timeout would fail every check.
    if (timeoutMs !== undefined && !(Number.isFinite(timeoutMs) && timeoutMs > 0 && timeoutMs <= 2_147_483_647)) {
        throw new Error(
            `conformanceSuite: timeoutMs must be a number of milliseconds above zero and at most 2147483647 (got ${String(timeoutMs)})`,
        )
    }
    if (typeof options.appDir !== 'string' || options.appDir === '') {
        throw new Error('conformanceSuite: appDir must name the app directory')
    }
    // Refused while the file is collected, before anything is registered.
    const outside = options.appDirOutsideCaller
    if (outside !== undefined) {
        if (typeof outside !== 'string' || !outside.trim()) {
            throw new Error('conformanceSuite: appDirOutsideCaller needs a reason')
        }
    } else {
        const testPath = expect.getState().testPath
        if (!testPath) throw new Error('conformanceSuite: call it at the top level of a Vitest test file')
        const mismatch = appDirMismatch(options.appDir, testPath)
        if (mismatch) throw new Error(mismatch)
    }
    // Before the checks, so the scratch directories' cleanup is this file's own, at its top level, and runs after the
    // checks' teardown, even under `isolate: false`, where the helper loads once per worker (../tmp-dir.ts).
    registerTestTmpDirCleanup()
    const context: CheckContext = {
        appDir: path.resolve(options.appDir),
        ...('appContext' in options ? { appContext: { value: options.appContext } } : {}),
        ...(options.auditListSubject === undefined ? {} : { auditListSubject: { value: options.auditListSubject } }),
        ...(options.orgIdSources === undefined ? {} : { orgIdSources: options.orgIdSources }),
        ...(options.themeFunctions || options.themeVariants
            ? {
                  theme: {
                      ...(options.themeFunctions ? { functions: options.themeFunctions } : {}),
                      ...(options.themeVariants ? { variants: options.themeVariants } : {}),
                  },
              }
            : {}),
    }
    registerChecks({
        caller: 'conformanceSuite',
        runner: 'unit',
        implementations: IMPLEMENTATIONS,
        optOut,
        context,
        ...(timeoutMs === undefined ? {} : { minTimeoutMs: timeoutMs }),
    })
}
