import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Membership } from '../ports/auth'
import type { DbPort } from '../ports/db'
import type { EmailMessage } from '../ports/email'
import type { NotifyDeps } from './notify'
import type { SmsMessage } from './sms'

/**
 * The days a notice's email and SMS name, in the recipient's display zone (safeinsights/sssb#460): their own zone where
 * the deployment can say it (`resolveTimeZone`), then the zone of the team the notice is in, then the deployment's
 * (`DISPLAY_TIME_ZONE`); none set, the UTC day, as before. The channels run inline, the translator echoes its key and
 * values, and the preferences read, the in-app row and the team's zone are stubbed: what is asserted is the copy the
 * email and SMS are handed, and the payload the bell's row keeps.
 */

vi.mock('./defer', () => ({ deferAfterResponse: async (_label: string, fn: () => Promise<void>) => fn() }))
vi.mock('next-intl/server', () => ({
    getTranslations:
        async ({ locale }: { locale: string }) =>
        (key: string, values?: Record<string, string>) =>
            `${locale}:${key}${values ? ` ${Object.values(values).join(' ')}` : ''}`,
}))
const inserted: Array<{ payload: unknown }> = []
vi.mock('../db/notifications', () => ({
    readPrefRows: async () => [],
    insertNotification: async (_db: unknown, row: { payload: unknown }) => void inserted.push(row),
}))
const orgZone = vi.hoisted(() => ({ value: null as string | null | Error }))
vi.mock('../db/org-time-zone', () => ({
    orgTimeZone: async () => {
        if (orgZone.value instanceof Error) throw orgZone.value
        return orgZone.value
    },
}))

const MEMBER = {
    id: 'fixture-recipient',
    email: 'recipient@example.test',
    name: 'Recipient',
    role: 'admin',
    status: 'active',
} as Membership

/** 03:00 UTC on the 5th: the 4th in Chicago, the 5th in Tokyo. */
const HOLD_UNTIL = '2026-12-05T03:00:00.000Z'

async function sendHeld(deps: Partial<NotifyDeps> = {}) {
    const { notifyMember } = await import('./notify')
    const sent: EmailMessage[] = []
    const texts: SmsMessage[] = []
    const reached = await notifyMember(
        {
            db: {} as DbPort,
            email: { send: async (message: EmailMessage) => void sent.push(message) },
            sms: async (message: SmsMessage) => void texts.push(message),
            ...deps,
        },
        {
            members: [MEMBER],
            tenantId: 'tenant',
            orgId: 'org',
            recipientUserId: MEMBER.id,
            kind: 'personal-data.erasure-held',
            payload: { requestId: 'r-1', email: 'gone@example.test', holdUntil: HOLD_UNTIL },
        },
    )
    expect(reached).toBe(true)
    expect(sent).toHaveLength(1)
    expect(texts).toHaveLength(1)
    return { subject: sent[0]!.subject, sms: texts[0]!.body }
}

beforeEach(() => {
    inserted.length = 0
    orgZone.value = null
    vi.stubEnv('DISPLAY_TIME_ZONE', '')
})

afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
})

describe("a notice's days in its recipient's display zone (#460)", () => {
    it("names the day in the recipient's own zone, with its short name, in the email and the SMS", async () => {
        orgZone.value = 'Asia/Tokyo'
        vi.stubEnv('DISPLAY_TIME_ZONE', 'Asia/Tokyo')
        const { subject, sms } = await sendHeld({ resolveTimeZone: () => 'America/Chicago' })
        expect(subject).toBe('en:notifications.subjectPersonalDataErasureHeld gone@example.test Dec 4, 2026 CST')
        expect(sms).toBe('en:notifications.smsPersonalDataErasureHeld gone@example.test Dec 4, 2026 CST')
        // The bell's row keeps the instant: its reader's page formats it.
        expect(inserted).toEqual([
            expect.objectContaining({ payload: expect.objectContaining({ holdUntil: HOLD_UNTIL }) }),
        ])
    })

    it("passes over a person's `browser`, which names no zone outside a browser, to their team's", async () => {
        orgZone.value = 'Asia/Tokyo'
        const { subject } = await sendHeld({ resolveTimeZone: () => 'browser', resolveLocale: () => 'en' })
        expect(subject).toBe('en:notifications.subjectPersonalDataErasureHeld gone@example.test Dec 5, 2026 GMT+9')
    })

    it("falls back to the deployment's zone when neither the person nor the team has one", async () => {
        vi.stubEnv('DISPLAY_TIME_ZONE', 'America/Los_Angeles')
        const { subject } = await sendHeld()
        expect(subject).toBe('en:notifications.subjectPersonalDataErasureHeld gone@example.test Dec 4, 2026 PST')
    })

    it('names the UTC day, as before, when no layer is set', async () => {
        const { subject, sms } = await sendHeld({ resolveTimeZone: () => undefined })
        expect(subject).toBe('en:notifications.subjectPersonalDataErasureHeld gone@example.test 2026-12-05')
        expect(sms).toBe('en:notifications.smsPersonalDataErasureHeld gone@example.test 2026-12-05')
    })

    it('passes over a layer it cannot read, and still delivers the notice', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        orgZone.value = new Error('relation "organizations" does not exist')
        vi.stubEnv('DISPLAY_TIME_ZONE', 'America/Los_Angeles')
        const { subject } = await sendHeld({
            resolveTimeZone: () => {
                throw new Error('no profile store')
            },
        })
        expect(subject).toBe('en:notifications.subjectPersonalDataErasureHeld gone@example.test Dec 4, 2026 PST')
        expect(warn).toHaveBeenCalledWith(expect.stringContaining("the recipient's own display time zone"))
        expect(warn).toHaveBeenCalledWith(expect.stringContaining("the recipient's team's display time zone"))
    })

    it('reads no zone for a kind whose copy names no day', async () => {
        const resolveTimeZone = vi.fn(() => 'America/Chicago')
        orgZone.value = new Error('must not be read')
        const warn = vi.spyOn(console, 'warn')
        const { notifyMember } = await import('./notify')
        const sent: EmailMessage[] = []
        await notifyMember(
            {
                db: {} as DbPort,
                email: { send: async (message: EmailMessage) => void sent.push(message) },
                sms: async () => undefined,
                resolveTimeZone,
            },
            {
                members: [MEMBER],
                tenantId: 'tenant',
                orgId: 'org',
                recipientUserId: MEMBER.id,
                kind: 'org.invited',
                payload: { email: 'new@example.test', role: 'member', orgName: 'Depot' },
            },
        )
        expect(sent).toHaveLength(1)
        expect(resolveTimeZone).not.toHaveBeenCalled()
        expect(warn).not.toHaveBeenCalled()
    })

    it('a malformed DISPLAY_TIME_ZONE is passed over, never costs the notice', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        vi.stubEnv('DISPLAY_TIME_ZONE', 'Not/AZone')
        const { subject } = await sendHeld()
        expect(subject).toBe('en:notifications.subjectPersonalDataErasureHeld gone@example.test 2026-12-05')
        expect(warn).toHaveBeenCalledWith(expect.stringContaining("the recipient's deployment's display time zone"))
    })
})
