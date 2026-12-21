import { describe, expect, it } from 'vitest'
import { NOTIFICATION_CHANNELS_IN_USE } from '@sssb/kit/core/notifications'
import { WEBHOOK_ENDPOINTS_OFFERED } from '@sssb/kit/core/webhook-events'

/**
 * What this app declares it uses, as SSSB's screens read it: they offer nothing else. Change it here when the seams
 * change: `notificationChannels` (src/app-config/notifications.ts) and `webhookEndpoints` (src/app-config/webhooks.ts).
 */
describe('the capabilities this app uses', () => {
    it('delivers notifications in the app and by email, and offers its teams webhook endpoints', () => {
        expect(NOTIFICATION_CHANNELS_IN_USE).toEqual(['in_app', 'email'])
        expect(WEBHOOK_ENDPOINTS_OFFERED).toBe(true)
    })
})
