import { isSimulated } from '../adapters/index'
import { serverSeam, warnSeamFailed } from '../adapters/server-seam'

/**
 * The SMS channel. SSSB ships no SMS vendor: an app that delivers SMS (`'sms'` in its notifications seam's
 * `notificationChannels`, `@sssb/kit/core/notifications`) supplies the channel itself, as the server-only seam's
 * `smsChannel` export (`src/app-config/server.ts`), over an adapter of its own in its `adapters/real/`, and real mode
 * sends through it. The simulated world never calls it: it records every message to `.data/sms/` (`fakeSendSms`,
 * `@sssb/kit/adapters/fake/sms`), which the Simulator's Messages tab shows. SSSB's SMS recipe, in its repository
 * (`docs/recipes/sms-twilio.md`), writes the channel for Twilio. The conformance suite's `sms-channel` check fails an
 * app that lists `'sms'` and whose server seam exports no `smsChannel`.
 */
export interface SmsMessage {
    /**
     * The recipient as the notice names them: their name, else their address, else their id. A display label, never a
     * phone number: SSSB holds none. The channel finds the number for `recipientUserId` in the app's own data or the
     * identity provider's.
     */
    to: string
    /** The composed message text, in the recipient's language (the fan-out translates it). */
    body: string
    /** The notification kind that produced it (`@sssb/kit/core/notifications`). */
    kind: string
    /** The recipient's user id, as the auth port gives it: whom to send to. */
    recipientUserId: string
}

/**
 * An SMS channel: sends one message, and throws when it was not sent. The fan-out (`./notify.ts`) runs it after the
 * response, so in a deployment a throw is a line in the server's log (`SSSB deferred work "notify-sms:<kind>" failed`),
 * never an answer to anyone. The type
 * of the server-only seam's `smsChannel`.
 */
export type SmsChannel = (message: SmsMessage) => Promise<void>

/** Why a real send failed when the app delivers SMS and supplies no channel: what the server's log says. */
export const NO_SMS_CHANNEL =
    "notificationChannels lists 'sms' and the server-only seam (src/app-config/server.ts) exports no smsChannel, " +
    "so no SMS is sent: export your SMS adapter's send function there as smsChannel (SSSB's SMS recipe), or take 'sms' " +
    'out of notificationChannels'

/** The app's channel, from the server-only seam, or a throw saying why there is none. */
async function appSmsChannel(): Promise<SmsChannel> {
    let seam: Record<string, unknown>
    try {
        seam = (await serverSeam()) as Record<string, unknown>
    } catch (error) {
        warnSeamFailed(error, 'no SMS is sent')
        throw error
    }
    const channel = seam['smsChannel']
    if (typeof channel !== 'function') throw new Error(NO_SMS_CHANNEL)
    return channel as SmsChannel
}

/**
 * Sends an SMS: in simulated mode to the catch-store (imported only there, so its `fs` code never reaches a real
 * build's path), and in real mode through the app's `smsChannel`. Real mode throws when the app supplies none, so a
 * missing channel is a line in the server's log on every send, never a silent drop.
 */
export const sendSms: SmsChannel = async (message) => {
    if (isSimulated) {
        const { fakeSendSms } = await import('../adapters/fake/sms')
        await fakeSendSms(message)
        return
    }
    const channel = await appSmsChannel()
    await channel(message)
}
