import path from 'node:path'
import { expect, test } from '@playwright/test'
import { TOTP_PERIOD_SECONDS, totpCode } from '@sssb/kit/testing/e2e'
import { seedPeople } from '../people'

/**
 * The static demo with a second factor required (`?second-factor=all`): a person with none signs in and is kept on the
 * security screen, with no header and no way to the app, sets one up, signs in again with its code and lands where they
 * were going. The twin of the simulated app's second-factor-required spec.
 */
const indexUrl = `file://${path.resolve(__dirname, '../../dist-demo/index.html')}?second-factor=all`

test('a person with no second factor sets one up, signs in with it and gets in', async ({ page }) => {
    await page.goto(indexUrl)
    await page.getByTestId('dashboard-link').click()
    await page.getByTestId(`person-${seedPeople.teamAdmin.id}`).click()

    await expect(page.getByTestId('security-pending-lead')).toBeVisible()
    await expect(page).toHaveURL(/#\/security$/)
    await expect(page.getByTestId('user-menu')).toHaveCount(0)
    await expect(page.getByTestId('signed-in-as')).toHaveCount(0)
    // Another route is sent back here.
    await page.goto(`${indexUrl}#/dashboard`)
    await expect(page).toHaveURL(/#\/security$/)

    await page.getByTestId('security-set-up').click()
    const secret = (await page.getByTestId('security-secret').textContent())!.trim()
    await page.getByTestId('security-code').fill(totpCode(secret, Date.now()))
    await page.getByTestId('security-code').press('Enter')
    await page.getByTestId('security-backup-saved').check()
    await page.getByTestId('security-done').click()

    // Setting one up is not passing one.
    await page.getByTestId('security-sign-in-again').click()
    await page.getByTestId(`person-${seedPeople.teamAdmin.id}`).click()
    const code = page.locator('[data-testid="second-factor-step"] input[name="code"]')
    // The next step's code: the set-up's was taken.
    await code.fill(totpCode(secret, Date.now() + TOTP_PERIOD_SECONDS * 1000))
    await code.press('Enter')

    await expect(page.getByTestId('signed-in-as')).toBeVisible()
    await expect(page).toHaveURL(/#\/dashboard$/)
    await expect(page.getByTestId('user-menu')).toBeVisible()
})

test('a pending person who gives a code on the security screen keeps Continue as the frame appears', async ({
    page,
}) => {
    await page.goto(indexUrl)
    await page.getByTestId('dashboard-link').click()
    await page.getByTestId(`person-${seedPeople.teamAdmin.id}`).click()
    await expect(page.getByTestId('security-pending-lead')).toBeVisible()
    // Where they are going: the team page, which sends them back here while the session is pending.
    await page.goto(`${indexUrl}#/org`)
    await expect(page).toHaveURL(/#\/security$/)

    await page.getByTestId('security-set-up').click()
    const secret = (await page.getByTestId('security-secret').textContent())!.trim()
    await page.getByTestId('security-code').fill(totpCode(secret, Date.now()))
    await page.getByTestId('security-code').press('Enter')
    await page.getByTestId('security-backup-saved').check()
    await page.getByTestId('security-done').click()
    await expect(page.getByTestId('user-menu')).toHaveCount(0)

    // A code now, on the screen itself: the session counts, the frame appears around the page, and the way on stays.
    await page.getByTestId('security-verify').click()
    // The next step's code: the set-up's was taken.
    await page.getByTestId('confirm-identity-code').fill(totpCode(secret, Date.now() + TOTP_PERIOD_SECONDS * 1000))
    await page.getByTestId('confirm-identity-code').press('Enter')
    await expect(page.getByTestId('user-menu')).toBeVisible()
    const onward = page.getByTestId('security-continue')
    await expect(onward).toHaveAttribute('href', '#/org')
    await onward.click()
    await expect(page.getByTestId('member-table')).toBeVisible()
})
