import path from 'node:path'
import { describe, expect, it } from 'vitest'
import registry from './checks.json'
import { registerConformanceSuite } from './conformance/suite'
import { conformanceSuite } from './index'

/**
 * The conformance suite, run against the framework's OWN seam (packages/kit/test-fixture), exactly as every app runs
 * it against its own from `src/sssb.conformance.test.ts`. The fixture opts out of seven checks, which also keeps the
 * opt-out path exercised: its routes are a reference tree under `test-fixture/api`, not an app's `src/app`, and the
 * kit's own scan (packages/kit/src/authz/authorized-mutations.test.ts) is what walks them; and with no `src/app` it
 * renders no page to hold to `real-auth-provider`, `second-factor-page`, `simulated-only` or `theme-provider`, which
 * ./conformance/auth-provider.test.ts, ./conformance/second-factor-page.test.ts, ./conformance/simulated-only.test.ts and
 * ./conformance/theme-provider.test.ts run on scratch apps; nor any `src` for `org-id-sources` to read, which ./conformance/org-id-sources.test.ts runs on
 * scratch apps too; nor a `src/app` route registering a webhook endpoint for `webhook-endpoints`, which
 * ./conformance/webhook-endpoints.test.ts runs on scratch apps.
 */
registerConformanceSuite({
    appDir: path.resolve(import.meta.dirname, '../../test-fixture'),
    appDirOutsideCaller: "the kit's own run: the fixture is SSSB's stand-in app, not this test file's package",
    optOut: {
        'authz-mutations':
            "the fixture's routes live under test-fixture/api, not src/app; authorized-mutations.test.ts scans them",
        'real-auth-provider':
            'the fixture has no src/app and renders no page; auth-provider.test.ts runs the check on scratch apps',
        'second-factor-page':
            'the fixture has no src/app and renders no page; second-factor-page.test.ts runs the check on scratch apps',
        'simulated-only':
            'the fixture has no src/app for a real build to load; simulated-only.test.ts runs the check on scratch apps',
        'theme-provider':
            'the fixture has no src and renders no theme; theme-provider.test.ts runs the check on scratch apps',
        'org-id-sources':
            'the fixture has no src for the check to read; org-id-sources.test.ts runs it on scratch apps',
        'webhook-endpoints':
            "the fixture's routes live under test-fixture/api, not src/app; webhook-endpoints.test.ts runs the check on scratch apps",
    },
})

describe('conformanceSuite refuses, while the file is collected', () => {
    it('an opt-out naming a check it does not register', () => {
        expect(() => conformanceSuite({ appDir: '.', optOut: { 'i18n-parit': 'typo' } })).toThrow(
            /optOut names "i18n-parit", which is not a check this suite registers/,
        )
        // A contract check is not the unit suite's to leave out.
        expect(() => conformanceSuite({ appDir: '.', optOut: { 'contract-rls': 'not here' } })).toThrow(
            /optOut names "contract-rls"/,
        )
    })

    it('a timeoutMs that is not a number of milliseconds above zero, or that no timer can hold', () => {
        for (const timeoutMs of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 31])
            expect(() => conformanceSuite({ appDir: '.', timeoutMs }), String(timeoutMs)).toThrow(
                /timeoutMs must be a number of milliseconds above zero/,
            )
    })

    it("an appDir that is not the calling file's app, naming both", () => {
        const starter = path.resolve(import.meta.dirname, '../../../../apps/starter')
        expect(() => conformanceSuite({ appDir: starter })).toThrow(
            new RegExp(`appDir is ${starter}.*belongs to ${path.resolve(import.meta.dirname, '../..')}`),
        )
        // The exemption is SSSB's own: the published entry does not take it, and ignores it when passed anyway.
        expect(() =>
            // @ts-expect-error appDirOutsideCaller is not a published option
            conformanceSuite({ appDir: starter, appDirOutsideCaller: 'an app turning the check off' }),
        ).toThrow(/appDir is .*belongs to/)
        expect(() => registerConformanceSuite({ appDir: starter, appDirOutsideCaller: ' ' })).toThrow(
            /appDirOutsideCaller needs a reason/,
        )
    })

    it('an opt-out without a reason', () => {
        expect(() => conformanceSuite({ appDir: '.', optOut: { 'seam-map': '  ' } })).toThrow(
            /optOut "seam-map" needs a reason/,
        )
    })
})

describe('checks.json', () => {
    it('names each check once, with a runner, a title and fixed test names', () => {
        const ids = registry.checks.map((check) => check.id)
        expect(new Set(ids).size).toBe(ids.length)
        for (const check of registry.checks) {
            expect(['unit', 'contract'], check.id).toContain(check.runner)
            expect(check.title.length, check.id).toBeGreaterThan(0)
            expect(check.tests.length, check.id).toBeGreaterThan(0)
            expect(new Set(check.tests).size, check.id).toBe(check.tests.length)
            // Vitest formats `%` sequences in some names; a full name doctor computes must be the name Vitest lists.
            expect(
                [check.title, ...check.tests].filter((name) => name.includes('%') || name.includes(' > ')),
                check.id,
            ).toEqual([])
        }
    })
})
