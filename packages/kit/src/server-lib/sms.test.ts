import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * `sendSms` sends through the app's own channel in real mode, the server-only seam's `smsChannel`, and through the
 * simulated world's catch-store in simulated mode; with no channel, real mode throws rather than drop the message.
 */
const h = vi.hoisted(() => ({ simulated: false, caught: [] as unknown[] }))
vi.mock('../adapters/index', () => ({
    get isSimulated() {
        return h.simulated
    },
}))
vi.mock('../adapters/fake/sms', () => ({
    fakeSendSms: async (message: unknown) => {
        h.caught.push(message)
    },
}))

const MESSAGE = {
    to: 'Ada Keeper',
    body: 'A docket was flagged',
    kind: 'docket.flagged',
    recipientUserId: 'fixture-lead',
}

beforeEach(async () => {
    h.simulated = false
    h.caught.length = 0
    ;(await import('@sssb/app-config/server')).sentSms.length = 0
})
afterEach(() => {
    vi.doUnmock('@sssb/app-config/server')
    vi.resetModules()
})

describe('sendSms', () => {
    it("sends through the server seam's smsChannel in real mode", async () => {
        const { sendSms } = await import('./sms')
        await sendSms(MESSAGE)
        expect((await import('@sssb/app-config/server')).sentSms).toEqual([MESSAGE])
        expect(h.caught).toEqual([])
    })

    it('records to the catch-store in simulated mode, and never calls the app channel', async () => {
        h.simulated = true
        const { sendSms } = await import('./sms')
        await sendSms(MESSAGE)
        expect(h.caught).toEqual([MESSAGE])
        expect((await import('@sssb/app-config/server')).sentSms).toEqual([])
    })

    it('throws in real mode when the server seam exports no smsChannel, so the drop is in the log', async () => {
        vi.resetModules()
        // A seam with no smsChannel: named as undefined, since Vitest's mocked module throws for an export it lacks.
        vi.doMock('@sssb/app-config/server', () => ({ appContext: {}, smsChannel: undefined }))
        const { sendSms, NO_SMS_CHANNEL } = await import('./sms')
        await expect(sendSms(MESSAGE)).rejects.toThrow(NO_SMS_CHANNEL)
    })

    it('throws, and says so once in the log, when the server seam fails to load', async () => {
        vi.resetModules()
        vi.doMock('@sssb/app-config/server', () => {
            throw new Error('the registry needs DATABASE_URL')
        })
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        const { sendSms } = await import('./sms')
        await expect(sendSms(MESSAGE)).rejects.toThrow()
        expect(warn).toHaveBeenCalledWith(expect.stringMatching(/so no SMS is sent/))
        warn.mockRestore()
    })
})
