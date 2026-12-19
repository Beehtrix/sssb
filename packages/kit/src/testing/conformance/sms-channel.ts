import { expect } from 'vitest'
import { NOTIFICATION_CHANNELS_IN_USE } from '../../core/notifications'
import { serverSeamSurelyExports } from './server-seam-source'
import type { CheckImpl } from './types'

/**
 * `sms-channel`: an app that delivers SMS supplies the channel its deployment sends it through. SSSB ships no SMS vendor:
 * real mode sends through the server-only seam's `smsChannel` (`@sssb/kit/server-lib/sms`), and the simulated world
 * records every message to its catch-store instead, so without this check an app could offer SMS in `pnpm dev` and drop
 * every message deployed. The app delivers SMS when its notifications seam lists `'sms'` in `notificationChannels`
 * (`NOTIFICATION_CHANNELS_IN_USE`; the default leaves it out). Its server seam then exports `smsChannel` as a function;
 * a seam that cannot load under Vitest (one that imports its registry, and so `server-only`) is read from its source,
 * which must export the name itself: `export { smsChannel } from '../adapters/index'`, an exported function, or an
 * exported `const` (an `export *` or a destructured binding cannot say). An app that offers SMS on purpose with no deployment behind it (a demonstration) opts the
 * check out with its reason.
 */
export const smsChannel: CheckImpl = {
    tests: {
        'the app delivers no SMS, or its server seam supplies the channel': async ({ appDir }) => {
            if (!NOTIFICATION_CHANNELS_IN_USE.includes('sms')) return
            let seam: Record<string, unknown> | null
            try {
                seam = (await import('@sssb/app-config/server')) as Record<string, unknown>
            } catch {
                seam = null
            }
            const supplied =
                seam === null
                    ? serverSeamSurelyExports(appDir, 'smsChannel')
                    : typeof (Object.hasOwn(seam, 'smsChannel') ? seam['smsChannel'] : undefined) === 'function'
            expect(
                supplied,
                "notificationChannels (src/app-config/notifications.ts) lists 'sms', and the server-only seam " +
                    '(src/app-config/server.ts) exports no smsChannel function (or, where the seam cannot load under Vitest, does not ' +
                    'export it by name), so a deployment would offer SMS and ' +
                    "send none: export your SMS adapter's send function there as smsChannel (SSSB's SMS recipe), take " +
                    "'sms' out of notificationChannels, or opt this check out with a reason",
            ).toBe(true)
        },
    },
}
