import { createHmac } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { TOTP_PERIOD_SECONDS, totpCode } from '@sssb/kit/testing/e2e'
import { APP_SLUG } from '../../config/app'
import { seedPeople } from '../people'

/**
 * A server that requires a second factor of every session (the `second-factor-required` project's own, with
 * `AUTH_SECOND_FACTOR=all`): a person with none signs in and is sent to the security page, the API refuses them, they
 * set up an authenticator app, give its next code on the same page, and continue where they were going without signing
 * in again.
 */
const PERSON = seedPeople.teamAdmin.id

/**
 * Makes the browser's session `minutes` older, as if it had passed its second factor that long ago: the simulated
 * session records when in a signed claim, rewritten here with the test world's own secret. No route of the app does
 * this; the secret is a file of the world this test's server was given.
 */
async function ageSecondFactor(page: Page, minutes: number): Promise<void> {
    const session = (await page.context().cookies()).find((cookie) => cookie.name === `${APP_SLUG}_session`)!
    const [header, body] = session.value.split('.')
    const claims = JSON.parse(Buffer.from(body!, 'base64url').toString()) as { sf: number }
    const aged = Buffer.from(JSON.stringify({ ...claims, sf: claims.sf - minutes * 60 })).toString('base64url')
    const secret = readFileSync(path.join(process.env['E2E_SECOND_FACTOR_WORLD']!, 'auth', 'dev-secret'), 'utf8')
    const signature = createHmac('sha256', secret).update(`${header}.${aged}`).digest('base64url')
    await page.context().addCookies([{ ...session, value: `${header}.${aged}.${signature}` }])
}

test('a person with no second factor sets one up, gives a code and gets in', async ({ page }) => {
    // The world as the server started it, whatever an earlier attempt of this test set up: nobody has a factor.
    expect((await page.request.post('/api/simulator/reset', { data: {} })).ok()).toBe(true)

    // Signs in, and is sent from the dashboard to the security page.
    await page.goto('/en/dashboard')
    await page.waitForURL('**/en/signin')
    await page.getByTestId(`person-${PERSON}`).click()
    await page.waitForURL('**/en/security?returnTo=%2Fen%2Fdashboard')
    await expect(page.getByTestId('security-pending-lead')).toBeVisible()
    // A session pending a second factor is nobody to the app: the page is bare, with no frame around it.
    await expect(page.locator('[data-sssb-app-header]')).toHaveCount(0)

    // A route refuses the session, and says why.
    const refused = await page.evaluate(async () => {
        const response = await fetch('/api/personal-data')
        return [response.status, await response.json()]
    })
    expect(refused).toEqual([401, { error: 'second-factor-required' }])

    // The Set up button can be pressed before the page is interactive and then does nothing, so it is pressed again
    // until the secret is there.
    const secretText = page.getByTestId('security-secret')
    await expect(async () => {
        if (!(await secretText.isVisible())) await page.getByTestId('security-set-up').click({ timeout: 2_000 })
        await expect(secretText).toBeVisible({ timeout: 4_000 })
    }).toPass()
    const secret = (await secretText.textContent())!.trim()
    await page.getByTestId('security-code').fill(totpCode(secret, Date.now()))
    await page.getByTestId('security-code').press('Enter')
    // `textContent` waits for the list, which `allTextContents` would read as empty before it is drawn.
    const backupCode = (await page.getByTestId('security-backup-codes').locator('li').first().textContent())!.trim()
    await page.getByTestId('security-backup-saved').check()
    await page.getByTestId('security-done').click()

    // Setting one up is not passing one: give a code on the same page, the next step's (the set-up's was taken). Signing
    // in again is still offered beside it.
    await expect(page.getByTestId('security-sign-in-again')).toBeVisible()
    await page.getByTestId('security-verify').click()
    await page.getByTestId('confirm-identity-code').fill(totpCode(secret, Date.now() + TOTP_PERIOD_SECONDS * 1000))
    await page.getByTestId('confirm-identity-submit').click()
    // The session now counts, so the page is framed, which mounts the screen again: it still offers the way on, from
    // the `returnTo` in the address.
    await expect(page.locator('[data-sssb-app-header]')).toBeVisible()
    await page.getByTestId('security-continue').click()

    await page.waitForURL('**/en/dashboard')
    await expect(page.getByTestId('signed-in-as')).toBeVisible()

    // Later: the second factor is no longer recent, so asking to be erased asks for one first (a backup code, since the
    // app's next code was just used), then asks for the erasure, which the person then cancels during its hold. (Asking
    // for a copy of their data is stepped up the same way, but an app that keeps no storage offers no copy.)
    await ageSecondFactor(page, 30)
    await page.goto('/en/profile')
    await page.getByTestId('your-data-erase-open').click()
    await expect(async () => {
        await page.getByTestId('your-data-erase-confirm-input').fill(seedPeople.teamAdmin.email)
        await expect(page.getByTestId('your-data-erase-submit')).toBeEnabled({ timeout: 1_000 })
    }).toPass()
    await page.getByTestId('your-data-erase-submit').click()
    await page.getByTestId('confirm-identity-switch').click()
    await page.getByTestId('confirm-identity-code').fill(backupCode)
    await page.getByTestId('confirm-identity-submit').click()
    await expect(page.getByTestId('confirm-identity')).toBeHidden()
    await expect(page.getByTestId('your-data-erase-status')).toHaveAttribute('data-state', 'held')
    await page.getByTestId('your-data-erase-cancel').click()
    await expect(page.getByTestId('your-data-erase-open')).toBeVisible()
})
