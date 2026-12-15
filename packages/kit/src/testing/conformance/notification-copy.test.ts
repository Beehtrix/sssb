import { describe, expect, it } from 'vitest'
import enFramework from '../../i18n/messages/en.json'
import esFramework from '../../i18n/messages/es.json'
import {
    FRAMEWORK_NOTIFICATION_KINDS,
    NOTIFICATION_CHANNELS,
    type NotificationCopy,
    type NotificationKind,
    type NotificationPayload,
    kindLabelKey,
} from '../../core/notifications'
import { copyFieldsFor, messageAt, notificationCopyProblems, STAND_IN_READS, standInPayload } from './notification-copy'

// The fixture's one app kind (its seam, packages/kit/test-fixture/app-config/notifications.ts).
const KIND = 'docket.flagged' as NotificationKind

const catalog = (messages: Record<string, string>) => ({ appNotifications: messages })
const FULL = {
    kindDocketFlagged: 'Docket flagged',
    titleDocketFlagged: 't',
    bodyDocketFlagged: 'b',
    smsDocketFlagged: 's',
    subjectDocketFlagged: 'j',
}
const without = (key: keyof typeof FULL) => catalog(Object.fromEntries(Object.entries(FULL).filter(([k]) => k !== key)))

const problemsOf = (catalogs: Record<string, ReturnType<typeof catalog>>, labels = true) =>
    notificationCopyProblems([KIND], catalogs, {
        labels,
        payloadsFor: () => [standInPayload()],
        channels: NOTIFICATION_CHANNELS,
    })

describe('notification-copy: what it finds missing', () => {
    it('passes a catalog with the label and every copy key, in every locale', () => {
        expect(problemsOf({ en: catalog(FULL), es: catalog(FULL) })).toEqual([])
    })

    it('names a missing label, and a missing copy key, by locale, kind and path', () => {
        expect(problemsOf({ en: catalog(FULL), es: without('kindDocketFlagged') })).toEqual([
            'es: docket.flagged needs appNotifications.kindDocketFlagged',
        ])
        expect(problemsOf({ en: without('smsDocketFlagged'), es: catalog(FULL) })).toEqual([
            'en: docket.flagged needs appNotifications.smsDocketFlagged',
        ])
    })

    it('names a key missing from every locale alike, which en/es parity cannot see', () => {
        expect(problemsOf({ en: without('bodyDocketFlagged'), es: without('bodyDocketFlagged') })).toEqual([
            'en: docket.flagged needs appNotifications.bodyDocketFlagged',
            'es: docket.flagged needs appNotifications.bodyDocketFlagged',
        ])
    })

    it('asks for the label at the path the preferences grid uses', () => {
        expect(kindLabelKey('ticket.assigned' as NotificationKind)).toBe('kindTicketAssigned')
        expect(kindLabelKey('personal-data.export-ready' as NotificationKind)).toBe('kindPersonalDataExportReady')
        expect(problemsOf({ en: catalog({}) }, true)).toContain(
            'en: docket.flagged needs appNotifications.kindDocketFlagged',
        )
    })

    it('asks only for the keys of the channels the app delivers on', () => {
        expect(copyFieldsFor(['in_app'])).toEqual(['titleKey', 'bodyKey'])
        expect(copyFieldsFor(['email'])).toEqual(['titleKey', 'bodyKey', 'subjectKey', 'actionKey'])
        expect(copyFieldsFor(['sms'])).toEqual(['smsKey'])
        const noSms = notificationCopyProblems(
            [KIND],
            { en: without('smsDocketFlagged') },
            {
                labels: false,
                payloadsFor: () => [standInPayload()],
                channels: ['in_app', 'email'],
            },
        )
        expect(noSms).toEqual([])
    })

    it('does not count a namespace, a nested object or an empty string as a message', () => {
        expect(messageAt({ appNotifications: { titleX: { nested: 'x' } } }, 'appNotifications.titleX')).toBeUndefined()
        expect(messageAt({ appNotifications: { titleX: '' } }, 'appNotifications.titleX')).toBeUndefined()
        expect(messageAt({ appNotifications: 'flat' }, 'appNotifications')).toBe('flat')
        expect(messageAt({}, 'toString')).toBeUndefined()
    })

    it('names a copy function that throws, and a key that is not a string, and asks for an actionKey only when there is one', () => {
        const copyOf = (copy: Partial<NotificationCopy>) => () =>
            ({
                ...{ titleKey: 'titleDocketFlagged', bodyKey: 'bodyDocketFlagged', smsKey: 'smsDocketFlagged' },
                subjectKey: 'subjectDocketFlagged',
                values: {},
                namespace: 'appNotifications',
                ...copy,
            }) as NotificationCopy
        const run = (fn: (kind: NotificationKind, payload: NotificationPayload) => NotificationCopy) =>
            notificationCopyProblems(
                [KIND],
                { en: catalog(FULL) },
                { labels: false, payloadsFor: () => [standInPayload()], copyOf: fn, channels: NOTIFICATION_CHANNELS },
            )
        expect(run(copyOf({}))).toEqual([])
        expect(run(copyOf({ actionKey: 'actionDocketFlagged' }))).toEqual([
            'en: docket.flagged needs appNotifications.actionDocketFlagged',
        ])
        expect(run(copyOf({ smsKey: undefined as unknown as string }))).toEqual([
            "docket.flagged: its copy's smsKey is not a key (undefined)",
        ])
        expect(run(copyOf({ titleKey: '' }))).toEqual([`docket.flagged: its copy's titleKey is not a key ("")`])
        expect(
            run(() => {
                throw new Error('payload.when is not a Date')
            }),
        ).toEqual([
            'docket.flagged: its copy function threw (payload.when is not a Date); the check reads its keys by calling it ' +
                'with a stand-in payload, so name them without reading the payload',
        ])
    })
})

describe('notification-copy: the stand-in payload', () => {
    it('reads as text, compares as no number, can be called, and is not a promise', async () => {
        // A payload as a copy function reads one: the stand-in answers every field, whatever its type says.
        const p = standInPayload() as unknown as {
            subject: string
            org: { name: string }
            count: number
            status: string
            items: { map: (f: (x: unknown) => unknown) => { join: (s: string) => string } }
            when: Date
        }
        expect(String(p.subject)).toBe('sample')
        expect(`${p.org.name}`).toBe('sample')
        expect(p.count > 1).toBe(false)
        expect(p.status === 'failed').toBe(false)
        expect(String(p.items.map((x: unknown) => x).join(', '))).toBe('sample')
        expect(JSON.stringify({ v: p.when })).toBe('{"v":"sample"}')
        await expect(Promise.resolve(p)).resolves.toBe(p)
    })

    it('throws, rather than spin, once a copy function has read it as often as a loop would', () => {
        const p = standInPayload() as unknown as { parent: unknown }
        let node: { parent: unknown } = p
        expect(() => {
            for (;;) node = node.parent as { parent: unknown }
        }).toThrow(`the stand-in payload was read more than ${STAND_IN_READS} times`)
        // and one that reads a few fields, as a copy does, is nowhere near it
        const q = standInPayload() as unknown as Record<string, unknown>
        expect(() => Array.from({ length: 100 }, (_, i) => String(q[`f${i}`]))).not.toThrow()
    })
})

/**
 * The framework's own kinds: its catalog (en and es) holds each one's label and every key its copy names, for every
 * payload that picks other keys. Typed by kind, so a framework kind added without its payloads fails to compile.
 */
const FRAMEWORK_PAYLOADS: Readonly<Record<(typeof FRAMEWORK_NOTIFICATION_KINDS)[number], readonly object[]>> = {
    'org.invited': [{ email: 'a@example.test', role: 'staff', orgName: 'Depot' }],
    'job.completed': [
        { jobId: 'j', jobKind: 'k', status: 'completed' },
        { jobId: 'j', jobKind: 'k', status: 'failed' },
        { jobId: 'j', jobKind: 'k', status: 'failed', attempts: 3 },
    ],
    'personal-data.erasure-held': [{ requestId: 'r', email: 'a@example.test', holdUntil: '2026-12-31' }],
    'personal-data.erasure-stuck': [
        { requestId: 'r', code: 'erase.replay', attempts: 5 },
        { requestId: 'r', code: 'subject', attempts: 5 },
        { requestId: 'r', code: 'erase.step', attempts: 5 },
    ],
    'personal-data.export-ready': [{ requestId: 'r', expiresAt: '2026-12-31' }],
}

describe("notification-copy: the framework's own kinds", () => {
    it('the framework catalog holds every framework kind’s label and copy, for each payload that names other keys, in en and es', () => {
        expect(
            notificationCopyProblems(
                FRAMEWORK_NOTIFICATION_KINDS,
                { en: enFramework, es: esFramework },
                {
                    labels: true,
                    channels: NOTIFICATION_CHANNELS,
                    payloadsFor: (kind) =>
                        FRAMEWORK_PAYLOADS[kind as keyof typeof FRAMEWORK_PAYLOADS] as readonly NotificationPayload[],
                },
            ),
        ).toEqual([])
    })
})
