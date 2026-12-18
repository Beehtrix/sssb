import { describe, expect, it } from 'vitest'
import {
    FRAMEWORK_NOTIFICATION_KINDS,
    NOTIFICATION_CHANNELS,
    NOTIFICATION_KINDS,
    type NotificationPrefRow,
    isChannelEnabled,
    isNotificationChannel,
    isNotificationKind,
    notificationCopy,
    resolveEnabledChannels,
    unreadCount,
} from './notifications'

// The app kind and its copy are exercised in src/app-config/notifications.test.ts — this covers the
// framework kinds + the composition.

describe('notification registry', () => {
    it('has the framework kinds and three channels', () => {
        expect(FRAMEWORK_NOTIFICATION_KINDS).toEqual([
            'org.invited',
            'job.completed',
            'personal-data.erasure-held',
            'personal-data.erasure-stuck',
            'personal-data.export-ready',
        ])
        expect(NOTIFICATION_CHANNELS).toEqual(['in_app', 'email', 'sms'])
    })

    it('composes framework + app kinds into the registry', () => {
        // The framework kinds are always present; the app registers additional kinds (proven downstream).
        for (const kind of FRAMEWORK_NOTIFICATION_KINDS) expect(NOTIFICATION_KINDS).toContain(kind)
        expect(NOTIFICATION_KINDS.length).toBeGreaterThanOrEqual(FRAMEWORK_NOTIFICATION_KINDS.length)
    })

    it('guards kind and channel membership', () => {
        expect(isNotificationKind('org.invited')).toBe(true)
        expect(isNotificationKind('nope')).toBe(false)
        expect(isNotificationChannel('sms')).toBe(true)
        expect(isNotificationChannel('carrier-pigeon')).toBe(false)
    })
})

describe('resolveEnabledChannels — opt-out / default-on', () => {
    it('returns every channel when the user has no prefs (default-on)', () => {
        expect(resolveEnabledChannels([], 'org.invited')).toEqual(['in_app', 'email', 'sms'])
    })

    it('drops only the channel explicitly disabled for that kind', () => {
        const prefs: NotificationPrefRow[] = [{ kind: 'org.invited', channel: 'email', enabled: false }]
        expect(resolveEnabledChannels(prefs, 'org.invited')).toEqual(['in_app', 'sms'])
    })

    it('scopes a disable to its own kind — another kind is unaffected', () => {
        const prefs: NotificationPrefRow[] = [{ kind: 'job.completed', channel: 'sms', enabled: false }]
        expect(resolveEnabledChannels(prefs, 'job.completed')).toEqual(['in_app', 'email'])
        expect(resolveEnabledChannels(prefs, 'org.invited')).toEqual(['in_app', 'email', 'sms'])
    })

    it('an explicit enabled=true row is a no-op (the channel was on anyway)', () => {
        const prefs: NotificationPrefRow[] = [{ kind: 'org.invited', channel: 'sms', enabled: true }]
        expect(resolveEnabledChannels(prefs, 'org.invited')).toEqual(['in_app', 'email', 'sms'])
    })

    it('can disable every channel', () => {
        const prefs: NotificationPrefRow[] = NOTIFICATION_CHANNELS.map((channel) => ({
            kind: 'job.completed' as const,
            channel,
            enabled: false,
        }))
        expect(resolveEnabledChannels(prefs, 'job.completed')).toEqual([])
    })

    // An operators' safety alarm: a person's own rows never silence it (safeinsights/sssb#379's release review).
    it('ignores every row for personal-data.erasure-stuck, which nobody may turn off', () => {
        const prefs: NotificationPrefRow[] = NOTIFICATION_CHANNELS.map((channel) => ({
            kind: 'personal-data.erasure-stuck' as const,
            channel,
            enabled: false,
        }))
        expect(resolveEnabledChannels(prefs, 'personal-data.erasure-stuck')).toEqual(['in_app', 'email', 'sms'])
        expect(isChannelEnabled(prefs, 'personal-data.erasure-stuck', 'email')).toBe(true)
    })

    it('isChannelEnabled is the single-channel view of the resolver', () => {
        const prefs: NotificationPrefRow[] = [{ kind: 'org.invited', channel: 'email', enabled: false }]
        expect(isChannelEnabled(prefs, 'org.invited', 'email')).toBe(false)
        expect(isChannelEnabled(prefs, 'org.invited', 'in_app')).toBe(true)
    })
})

describe('notificationCopy (framework kinds)', () => {
    it('maps org.invited to its keys and values', () => {
        const copy = notificationCopy('org.invited', { email: 'x@y.z', role: 'member', orgName: 'Acme' })
        expect(copy.titleKey).toBe('titleOrgInvited')
        expect(copy.values).toEqual({ email: 'x@y.z', role: 'member', org: 'Acme' })
    })

    it('splits job.completed on status (completed vs failed)', () => {
        const done = notificationCopy('job.completed', { jobId: 'j1', jobKind: 'digest-email', status: 'completed' })
        const failed = notificationCopy('job.completed', { jobId: 'j1', jobKind: 'digest-email', status: 'failed' })
        expect(done.titleKey).toBe('titleJobCompleted')
        expect(failed.titleKey).toBe('titleJobFailed')
        expect(done.values).toEqual({ jobKind: 'digest-email' })
    })

    it('maps personal-data.erasure-held to its keys, naming the person by address only', () => {
        const copy = notificationCopy('personal-data.erasure-held', {
            requestId: 'r1',
            email: 'x@y.z',
            holdUntil: '2026-12-15',
        })
        expect(copy.titleKey).toBe('titlePersonalDataErasureHeld')
        expect(copy.namespace).toBe('notifications')
        expect(copy.values).toEqual({ email: 'x@y.z', holdUntil: '2026-12-15' })
        expect(copy.actionKey).toBeUndefined()
    })

    it('maps personal-data.erasure-stuck to its keys, naming the request and the step, never the person (#379)', () => {
        const copy = notificationCopy('personal-data.erasure-stuck', {
            requestId: 'r1',
            code: 'step-4.hook',
            attempts: 5,
        })
        expect(copy).toMatchObject({
            titleKey: 'titlePersonalDataErasureStuck',
            bodyKey: 'bodyPersonalDataErasureStuck',
            namespace: 'notifications',
            values: { requestId: 'r1', code: 'step-4.hook', attempts: '5' },
        })
        expect(
            notificationCopy('personal-data.erasure-stuck', { requestId: 'r1', code: 'subject', attempts: 5 }).bodyKey,
        ).toBe('bodyPersonalDataErasureStuckSubject')
        expect(
            notificationCopy('personal-data.erasure-stuck', { requestId: 'r1', code: 'erase.replay', attempts: 0 })
                .bodyKey,
        ).toBe('bodyPersonalDataErasureStuckReplay')
    })

    it("names the hold's end in the reader's display zone, and the UTC day without one (#460)", () => {
        const payload = { requestId: 'r1', email: 'x@y.z', holdUntil: '2026-12-05T03:00:00.000Z' }
        // West of UTC the instant falls on the day before: the day the person's own screen names.
        expect(
            notificationCopy('personal-data.erasure-held', payload, { locale: 'en', timeZone: 'America/Chicago' })
                .values,
        ).toEqual({ email: 'x@y.z', holdUntil: 'Dec 4, 2026 CST' })
        expect(
            notificationCopy('personal-data.erasure-held', payload, { locale: 'es', timeZone: 'Asia/Tokyo' }).values[
                'holdUntil'
            ],
        ).toBe(
            new Intl.DateTimeFormat('es', { dateStyle: 'medium', timeZone: 'Asia/Tokyo' }).format(
                Date.parse(payload.holdUntil),
            ) + ' GMT+9',
        )
        // No zone (no layer set, or no reader given): the UTC day, as the notice read before there was a display zone.
        expect(notificationCopy('personal-data.erasure-held', payload).values['holdUntil']).toBe('2026-12-05')
        expect(
            notificationCopy('personal-data.erasure-held', payload, { locale: 'en', timeZone: undefined }).values[
                'holdUntil'
            ],
        ).toBe('2026-12-05')
    })

    it('shows a notice written before the payload carried the instant as written, in any zone (#460)', () => {
        // A bare UTC day read as an instant would be midnight UTC, the day before in Chicago: it is shown as it is.
        for (const display of [undefined, { locale: 'en', timeZone: 'America/Chicago' }]) {
            expect(
                notificationCopy('personal-data.export-ready', { requestId: 'r1', expiresAt: '2026-12-08' }, display)
                    .values,
            ).toEqual({ expiresAt: '2026-12-08' })
        }
        expect(
            notificationCopy(
                'personal-data.export-ready',
                { requestId: 'r1', expiresAt: '2026-12-08T23:30:00.000Z' },
                { locale: 'en', timeZone: 'Pacific/Auckland' },
            ).values,
        ).toEqual({ expiresAt: 'Dec 9, 2026 GMT+13' })
    })

    it('maps personal-data.export-ready to its keys and a link label, naming the day the copy goes', () => {
        const copy = notificationCopy('personal-data.export-ready', { requestId: 'r1', expiresAt: '2026-12-08' })
        expect(copy.titleKey).toBe('titlePersonalDataExportReady')
        expect(copy.actionKey).toBe('actionPersonalDataExportReady')
        expect(copy.namespace).toBe('notifications')
        expect(copy.values).toEqual({ expiresAt: '2026-12-08' })
    })
})

describe('unreadCount', () => {
    it('counts only rows with a null readAt', () => {
        expect(unreadCount([{ readAt: null }, { readAt: '2026-07-23T00:00:00Z' }, { readAt: null }])).toBe(2)
        expect(unreadCount([])).toBe(0)
    })
})
