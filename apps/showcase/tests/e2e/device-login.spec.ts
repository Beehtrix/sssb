import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'
import { startDeviceLogin } from '../../scripts/cli-login'
import { signInAs } from './support/people'

/**
 * The device login's whole loop (safeinsights/sssb#108, phase 3; RFC 8628), as an app's CLI on a machine with no
 * browser runs it: the reference client (`scripts/cli-login.ts`) asks for its codes and polls from this test's process,
 * the person types the user code on the app's device page and approves, and the client collects a token that then
 * reads the ticket queue. The showcase has several tenants, so the client names its own.
 */

function originOf(baseURL: string | undefined): string {
    if (!baseURL) throw new Error('the Playwright config gives no baseURL')
    return new URL(baseURL).origin
}

test('the person types the code and approves; the CLI collects a token that works', async ({
    page,
    request,
    baseURL,
}) => {
    const device = await startDeviceLogin({ origin: originOf(baseURL), tenant: 'northwind', label: 'e2e sandbox' })
    try {
        // The address is the page alone: the person types the code there.
        expect(new URL(device.verificationUri).pathname).toBe('/en/device')
        expect(device.verificationUri).not.toContain(device.userCode)
        await signInAs(page, 'person-admin')
        await page.goto(device.verificationUri)
        await expect(page.getByTestId('device-approval')).toBeVisible()
        await page.waitForLoadState('networkidle')
        const results = await new AxeBuilder({ page }).analyze()
        expect(results.violations).toEqual([])

        await page.getByTestId('device-code').fill(device.userCode.toLowerCase())
        await page.getByTestId('device-continue').click()
        await expect(page.getByTestId('device-label')).toHaveValue('e2e sandbox')
        await page.getByTestId('device-approve').click()
        await expect(page.getByTestId('device-done')).toBeVisible()

        const token = await device.token
        expect(token).toMatch(/^sssb_pat_[0-9a-f]{32}_[0-9a-f]{64}$/)
        const tickets = await request.get('/api/tickets', { headers: { 'x-sssb-token': token } })
        expect(tickets.status()).toBe(200)
    } finally {
        device.stop()
    }
})

test('denying ends the CLI with access_denied', async ({ page, baseURL }) => {
    const device = await startDeviceLogin({ origin: originOf(baseURL), tenant: 'northwind' })
    try {
        await signInAs(page, 'person-admin')
        await page.goto(device.verificationUri)
        await page.getByTestId('device-code').fill(device.userCode)
        await page.getByTestId('device-continue').click()
        await page.getByTestId('device-deny').click()
        await expect(page.getByTestId('device-denied')).toBeVisible()
        await expect(device.token).rejects.toThrow(/access_denied/)
    } finally {
        device.stop()
    }
})

test('a code in the address is not read: the person types it', async ({ page }) => {
    await signInAs(page, 'person-admin')
    await page.goto('/en/device?user_code=BCDF-GHJK&code=BCDF-GHJK')
    await expect(page.getByTestId('device-code')).toHaveValue('')
})
