import { afterEach, describe, expect, it, vi } from 'vitest'

/**
 * `appNotificationCopy` is optional for an app that registers no notification kinds (safeinsights/sssb#115): the
 * framework reads it through the seam's namespace, so an empty registration is the whole off switch. The build requires
 * it once a kind is registered (`NotificationsSeamCopy` in `./notifications.ts`); a seam the type checker never saw (an
 * untyped one, or a test's mock) that registers a kind and no copy is told, when the kind's copy is asked for, which
 * export it lacks.
 */

async function coreOver(seam: Record<string, unknown>) {
    vi.resetModules()
    // `notificationChannels` is read as the module loads; a mock without it throws on the read.
    vi.doMock('@sssb/app-config/notifications', () => ({ notificationChannels: undefined, ...seam }))
    return import('./notifications')
}

afterEach(() => {
    vi.doUnmock('@sssb/app-config/notifications')
})

describe('a notifications seam with no copy', () => {
    it('registers no kinds, and every framework kind still has its copy', async () => {
        const core = await coreOver({ appNotificationKinds: [] })
        expect(core.NOTIFICATION_KINDS).toEqual(core.FRAMEWORK_NOTIFICATION_KINDS)
        expect(
            core.notificationCopy('org.invited', { email: 'x@y.z', role: 'member', orgName: 'Depot' }),
        ).toMatchObject({
            titleKey: 'titleOrgInvited',
            namespace: 'notifications',
        })
    })

    it("registers a kind it has no copy for: asking for that kind's copy names the missing export", async () => {
        const core = await coreOver({ appNotificationKinds: ['docket.flagged'] })
        expect(() =>
            core.notificationCopy('docket.flagged', { docketId: 'd-1', label: 'Late', orgName: 'Depot' }),
        ).toThrow(
            /"docket.flagged" has no copy: the notifications seam registers it, so it must export appNotificationCopy as a function/,
        )
    })

    it("delegates an app kind to the seam's copy when it has one, and stamps the app's namespace", async () => {
        const copy = vi.fn(() => ({ titleKey: 't', bodyKey: 'b', smsKey: 's', subjectKey: 'j', values: { a: '1' } }))
        const core = await coreOver({ appNotificationKinds: ['docket.flagged'], appNotificationCopy: copy })
        const payload = { docketId: 'd-1', label: 'Late', orgName: 'Depot' }
        expect(core.notificationCopy('docket.flagged', payload)).toEqual({
            titleKey: 't',
            bodyKey: 'b',
            smsKey: 's',
            subjectKey: 'j',
            values: { a: '1' },
            namespace: 'appNotifications',
        })
        expect(copy).toHaveBeenCalledWith('docket.flagged', payload)
    })
})
