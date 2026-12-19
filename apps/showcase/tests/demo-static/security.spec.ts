import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { clickUserMenuItem } from '../page-frame'
import { TOTP_PERIOD_SECONDS, totpCode } from '@sssb/kit/testing/e2e'

/**
 * The same walk as the simulated app's security spec, from `file://`: set up an authenticator app, sign in with a code
 * and with a backup code, replace the backup codes and remove the app, every sensitive change asking for a proof first.
 * The demo's world keeps the factors in memory, so each test starts with none, and the Simulator's People tab shows the
 * code the person's app would give, which is how the sign-in's code is read without a phone. The last test walks it with
 * only the demo's fill typing the codes.
 */
const indexUrl = `file://${path.resolve(__dirname, '../../dist-demo/index.html')}`
const PERSON = 'person-guest'

const codeField = (page: Page) => page.locator('[data-testid="second-factor-step"] input[name="code"]')

async function startSignIn(page: Page) {
    await page.getByTestId('dashboard-link').click()
    await page.getByTestId(`person-${PERSON}`).click()
}

async function signOut(page: Page) {
    // The security page is inside the page frame for a signed-in person, so its menu is there.
    await clickUserMenuItem(page, 'menu-signout')
    await expect(page.getByTestId('dashboard-link')).toBeVisible()
}

async function proveWithBackupCode(page: Page, code: string) {
    await expect(page.getByTestId('confirm-identity')).toBeVisible()
    await page.getByTestId('confirm-identity-switch').click()
    await page.getByTestId('confirm-identity-code').fill(code)
    await page.getByTestId('confirm-identity-code').press('Enter')
}

async function shownBackupCodes(page: Page): Promise<string[]> {
    const listed = page.getByTestId('security-backup-codes').locator('li')
    await expect(listed.first()).toBeVisible()
    return (await listed.allTextContents()).map((text) => text.trim())
}

async function saveBackupCodes(page: Page) {
    await page.getByTestId('security-backup-saved').check()
    await page.getByTestId('security-done').click()
    await expect(page.getByTestId('security-backup-codes')).toHaveCount(0)
}

test('set up an authenticator app, sign in with it and a backup code, replace the codes and remove it', async ({
    page,
}) => {
    await page.goto(indexUrl)
    await startSignIn(page)
    await expect(page.getByTestId('signed-in-as')).toBeVisible()

    await clickUserMenuItem(page, 'menu-security')
    await page.getByTestId('security-set-up').click()
    const secret = (await page.getByTestId('security-secret').textContent())!.trim()
    expect(secret).toMatch(/^[A-Z2-7]{32}$/)
    await page.getByTestId('security-code').fill(totpCode(secret, Date.now()))
    await page.getByTestId('security-code').press('Enter')
    const first = await shownBackupCodes(page)
    expect(first).toHaveLength(10)
    await saveBackupCodes(page)
    await expect(page.getByTestId('security-remove')).toBeVisible()

    // Signing in again asks for a code, and signs no one in without one.
    await signOut(page)
    await startSignIn(page)
    await expect(page.getByTestId('second-factor-step')).toBeVisible()
    await expect(page.getByTestId('signed-in-as')).toHaveCount(0)
    // The Simulator's People tab shows the code the app would give now.
    await page.getByTestId('simulator-pill').click()
    await expect(page.getByTestId(`authenticator-code-${PERSON}`)).toContainText(/\d{6}/)
    await codeField(page).fill(totpCode(secret, Date.now() + TOTP_PERIOD_SECONDS * 1000))
    await codeField(page).press('Enter')
    await expect(page.getByTestId('signed-in-as')).toBeVisible()

    // A backup code signs in once.
    await signOut(page)
    await startSignIn(page)
    await page.getByTestId('second-factor-choose-backup').click()
    await codeField(page).fill(first[0]!)
    await codeField(page).press('Enter')
    await expect(page.getByTestId('signed-in-as')).toBeVisible()
    await signOut(page)
    await startSignIn(page)
    await page.getByTestId('second-factor-choose-backup').click()
    await codeField(page).fill(first[0]!)
    await codeField(page).press('Enter')
    await expect(page.getByTestId('second-factor-step').getByRole('alert')).toBeVisible()
    await expect(page.getByTestId('signed-in-as')).toHaveCount(0)
    await codeField(page).fill(first[1]!)
    await codeField(page).press('Enter')
    await expect(page.getByTestId('signed-in-as')).toBeVisible()

    // New backup codes ask first, and replace the set.
    await clickUserMenuItem(page, 'menu-security')
    await page.getByTestId('security-new-codes').click()
    await expect(page.getByTestId('security-backup-codes')).toHaveCount(0)
    await proveWithBackupCode(page, first[2]!)
    const second = await shownBackupCodes(page)
    expect(second.some((code) => first.includes(code))).toBe(false)
    await saveBackupCodes(page)

    // Removing asks first too, and ends the codes with the app.
    await page.getByTestId('security-remove').click()
    await page.getByTestId('security-remove-confirm').click()
    await proveWithBackupCode(page, second[0]!)
    await expect(page.getByTestId('security-set-up')).toBeVisible()
    await signOut(page)
    await startSignIn(page)
    await expect(page.getByTestId('signed-in-as')).toBeVisible()
})

test("the demo's fill sets up an app and signs in with its code and a backup code, with nothing typed", async ({
    page,
}) => {
    await page.goto(indexUrl)
    await startSignIn(page)
    await expect(page.getByTestId('signed-in-as')).toBeVisible()

    // Setting up: the fill types the code the app shows for the secret on the page.
    await clickUserMenuItem(page, 'menu-security')
    await page.getByTestId('security-set-up').click()
    await page.getByTestId('demo-fill-setup-code').click()
    await expect(page.getByTestId('security-code')).toHaveValue(/^\d{6}$/)
    await page.keyboard.press('Enter')
    const codes = await shownBackupCodes(page)
    await saveBackupCodes(page)

    // Signing in: the fill types the person's current code, and focus is left in the field for Enter.
    await signOut(page)
    await startSignIn(page)
    await expect(page.getByTestId('second-factor-step')).toBeVisible()
    await page.getByTestId('demo-fill-authenticator-code').click()
    await expect(codeField(page)).toHaveValue(/^\d{6}$/)
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('signed-in-as')).toBeVisible()

    // And a backup code: one the person wrote down, as the panel showed it.
    await signOut(page)
    await startSignIn(page)
    await page.getByTestId('second-factor-choose-backup').click()
    await page.getByTestId('demo-fill-backup-code').click()
    await expect(codeField(page)).toHaveValue(codes[0]!)
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('signed-in-as')).toBeVisible()

    // A sensitive change asks for a proof, which the fill gives too. The app's codes for this step and the next were used
    // to set it up and sign in, so it has none until the clock moves on, and says so; a backup code is there at once.
    await clickUserMenuItem(page, 'menu-security')
    await page.getByTestId('security-new-codes').click()
    await expect(page.getByTestId('confirm-identity')).toBeVisible()
    await page.getByTestId('confirm-identity-switch').click()
    await page.getByTestId('demo-fill-backup-code').click()
    await expect(page.getByTestId('confirm-identity-code')).toHaveValue(codes[1]!)
    await page.keyboard.press('Enter')
    expect(await shownBackupCodes(page)).toHaveLength(10)
})
