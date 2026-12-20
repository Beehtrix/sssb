import { afterEach, describe, expect, it, vi } from 'vitest'

/**
 * What the app delivers on and what a person can receive (safeinsights/sssb#515), read from the seam: each case loads
 * the module afresh over a seam that declares (or omits) the optional exports.
 */

async function load(channels: unknown, hold = 'team-admins') {
    vi.resetModules()
    // A mocked module throws on a missing export, so "no export" is an undefined one, which the core reads the same.
    vi.doMock('@sssb/app-config/notifications', async (importOriginal) => ({
        ...(await importOriginal<Record<string, unknown>>()),
        notificationChannels: channels,
    }))
    vi.doMock('@sssb/app-config/personal-data', async (importOriginal) => {
        const actual = await importOriginal<typeof import('@sssb/app-config/personal-data')>()
        const policy = { ...actual.personalData.policy, notifyDuringHold: hold }
        return { ...actual, personalData: { ...actual.personalData, policy } }
    })
    return import('./notifications')
}

afterEach(() => {
    vi.doUnmock('@sssb/app-config/notifications')
    vi.doUnmock('@sssb/app-config/personal-data')
})

describe('the channels an app delivers on', () => {
    it('are in-app and email when the seam declares none: SMS needs the app to list it, and supply the channel', async () => {
        const core = await load(undefined)
        expect(core.NOTIFICATION_CHANNELS_IN_USE).toEqual(['in_app', 'email'])
        expect(core.resolveEnabledChannels([], 'org.invited')).toEqual(['in_app', 'email'])
        expect(core.isChannelEnabled([], 'org.invited', 'sms')).toBe(false)
    })

    it('include SMS only where the seam lists it', async () => {
        expect((await load(['in_app', 'email', 'sms'])).NOTIFICATION_CHANNELS_IN_USE).toEqual([
            'in_app',
            'email',
            'sms',
        ])
        expect((await load(['sms'])).NOTIFICATION_CHANNELS_IN_USE).toEqual(['sms'])
    })

    it("are the seam's, in the registry's order, and the fan-out's resolver enables no other", async () => {
        const core = await load(['email', 'in_app'])
        expect(core.NOTIFICATION_CHANNELS_IN_USE).toEqual(['in_app', 'email'])
        expect(core.resolveEnabledChannels([], 'org.invited')).toEqual(['in_app', 'email'])
        expect(core.isChannelEnabled([], 'org.invited', 'sms')).toBe(false)
    })

    it('are the default, in-app and email, when the declaration is not a non-empty list of channels', async () => {
        for (const bad of ['in_app', ['in_app', 'pager'], ['sms', 'pager'], [1], []]) {
            expect((await load(bad)).NOTIFICATION_CHANNELS_IN_USE).toEqual(['in_app', 'email'])
        }
    })
})

describe('the kinds a person can receive', () => {
    it("leave out the held-erasure notice where the app's policy sends none during the hold", async () => {
        const sends = await load(undefined, 'team-admins')
        expect(sends.NOTIFICATION_KINDS_IN_USE).toContain('personal-data.erasure-held')
        const silent = await load(undefined, 'none')
        expect(silent.NOTIFICATION_KINDS_IN_USE).not.toContain('personal-data.erasure-held')
        expect(silent.NOTIFICATION_KINDS_IN_USE).toEqual(
            silent.NOTIFICATION_KINDS.filter(
                (kind) => kind !== 'personal-data.erasure-held' && kind !== 'personal-data.erasure-stuck',
            ),
        )
    })

    // Nobody may turn the operators' stuck-erasure alarm off, so no grid offers it (safeinsights/sssb#379's release review).
    it('never offer the stuck-erasure alarm, whatever the policy', async () => {
        for (const policy of ['team-admins', 'none'] as const) {
            const loaded = await load(undefined, policy)
            expect(loaded.NOTIFICATION_KINDS).toContain('personal-data.erasure-stuck')
            expect(loaded.NOTIFICATION_KINDS_IN_USE).not.toContain('personal-data.erasure-stuck')
        }
    })

    it('still deliver the stuck-erasure alarm on only the channels the app delivers on', async () => {
        const narrow = await load(['in_app', 'email'])
        expect(narrow.resolveEnabledChannels([], 'personal-data.erasure-stuck')).toEqual(['in_app', 'email'])
    })
})

// One seam line must not stop a held erasure being announced, or a stuck one reaching an operator (safeinsights/sssb#568):
// the bell is where a team admin pauses a held erasure, and email or SMS may reach nobody.
describe('the framework notices that must reach someone', () => {
    it.each([[['email']], [['sms']], [['email', 'sms']]])(
        'go out in-app as well under a declaration without it (%j); every other kind keeps to the declaration',
        async (declared) => {
            const core = await load(declared)
            expect(core.NOTIFICATION_CHANNELS_IN_USE).toEqual(declared)
            for (const kind of ['personal-data.erasure-held', 'personal-data.erasure-stuck'] as const) {
                expect(core.resolveEnabledChannels([], kind), kind).toEqual(['in_app', ...declared])
            }
            for (const kind of ['org.invited', 'job.completed', 'personal-data.export-ready'] as const) {
                expect(core.resolveEnabledChannels([], kind), kind).toEqual(declared)
            }
        },
    )

    it("leave the held notice to a person's own preferences, and the alarm to nobody's", async () => {
        const core = await load(['email'])
        const off = (kind: 'personal-data.erasure-held' | 'personal-data.erasure-stuck') =>
            (['in_app', 'email'] as const).map((channel) => ({ kind, channel, enabled: false }))
        expect(core.resolveEnabledChannels(off('personal-data.erasure-held'), 'personal-data.erasure-held')).toEqual([])
        expect(core.resolveEnabledChannels(off('personal-data.erasure-stuck'), 'personal-data.erasure-stuck')).toEqual([
            'in_app',
            'email',
        ])
    })
})
