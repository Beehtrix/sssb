import { expect, test, type Page } from '@playwright/test'
import { openUserMenu } from '../page-frame'
import { TOTP_PERIOD_SECONDS, totpCode } from '@sssb/kit/testing/e2e'
import { seedPeople } from '../people'

/**
 * A person sets up an authenticator app from the security page, signs in with a code and with a backup code, replaces
 * the backup codes and removes the app: every sensitive change asks for a proof first, and the person ends as they began.
 *
 * Codes are made from the secret the setup screen shows, with the same pure module the simulated provider checks them
 * with. The provider accepts a code once and only for a step later than the last it took, so the sign-in's code is the
 * NEXT step's (within the one step either way it allows) and no step of this spec waits for the clock. Wrong codes count
 * towards a lockout of five minutes, so this spec gives none: the one refusal it looks for is a backup code used a second time.
 */
const PERSON = seedPeople.member.id

const codeField = (page: Page) => page.locator('[data-testid="second-factor-step"] input[name="code"]')

async function startSignIn(page: Page) {
    await page.goto('/en/signin')
    await page.getByTestId(`person-${PERSON}`).click()
}

async function signOut(page: Page) {
    await openUserMenu(page)
    await page.getByTestId('menu-signout').click()
    await page.waitForURL(/\/en\/?$/)
}

/** The sign-in's second step with a code, from the authenticator app or, with `kind`, a backup code. */
async function signInWith(page: Page, code: string, kind: 'authenticator' | 'backup' = 'authenticator') {
    await startSignIn(page)
    await expect(page.getByTestId('second-factor-step')).toBeVisible()
    if (kind === 'backup') await page.getByTestId('second-factor-choose-backup').click()
    await codeField(page).fill(code)
    await codeField(page).press('Enter')
}

/** A proof for a sensitive change: a backup code, which the proof step takes in place of the app's code. */
async function proveWithBackupCode(page: Page, code: string) {
    await expect(page.getByTestId('confirm-identity')).toBeVisible()
    await page.getByTestId('confirm-identity-switch').click()
    await page.getByTestId('confirm-identity-code').fill(code)
    await page.getByTestId('confirm-identity-code').press('Enter')
}

/** The codes on the backup-codes panel, as shown (`xxxxx-xxxxx`). */
async function shownBackupCodes(page: Page): Promise<string[]> {
    const listed = page.getByTestId('security-backup-codes').locator('li')
    await expect(listed.first()).toBeVisible()
    return (await listed.allTextContents()).map((text) => text.trim())
}

/** The security screen's own way back to the app, offered whether or not the page is framed. */
async function backToApp(page: Page) {
    await page.getByTestId('security-home').click()
    await page.waitForURL('**/dashboard')
}

async function saveBackupCodes(page: Page) {
    await page.getByTestId('security-backup-saved').check()
    await page.getByTestId('security-done').click()
    await expect(page.getByTestId('security-backup-codes')).toHaveCount(0)
}

test('set up an authenticator app, sign in with it and a backup code, replace the codes and remove it', async ({
    page,
}) => {
    // Signed in, the menu leads to the security page.
    await startSignIn(page)
    await page.waitForURL('**/dashboard')
    await openUserMenu(page)
    await page.getByTestId('menu-security').click()
    await page.waitForURL('**/en/security')
    // The page is framed for a person who is signed in: the app's header, and its user menu, are there.
    await expect(page.getByTestId('user-menu')).toBeVisible()
    await expect(page.locator('[data-sssb-app-header]')).toBeVisible()

    // Setting up shows the secret; its code, from the app, turns it on. The Set up button can be pressed before the page
    // is interactive and then does nothing, so it is pressed again until the secret is there.
    const secretText = page.getByTestId('security-secret')
    await expect(async () => {
        if (!(await secretText.isVisible())) await page.getByTestId('security-set-up').click({ timeout: 2_000 })
        await expect(secretText).toBeVisible({ timeout: 4_000 })
    }).toPass()
    const secret = (await secretText.textContent())!.trim()
    expect(secret).toMatch(/^[A-Z2-7]{32}$/)
    await page.getByTestId('security-code').fill(totpCode(secret, Date.now()))
    await page.getByTestId('security-code').press('Enter')

    // The backup codes are shown once.
    const first = await shownBackupCodes(page)
    expect(first).toHaveLength(10)
    await saveBackupCodes(page)
    await expect(page.getByTestId('security-remove')).toBeVisible()

    // Signing out and in again asks for a code: no code, no session. The framed page signs out from its own menu.
    await signOut(page)
    await startSignIn(page)
    await expect(page.getByTestId('second-factor-step')).toBeVisible()
    await expect(page).toHaveURL(/\/signin/)
    await signInWith(page, totpCode(secret, Date.now() + TOTP_PERIOD_SECONDS * 1000))
    await page.waitForURL('**/dashboard')

    // A backup code signs in once.
    await signOut(page)
    await signInWith(page, first[0]!, 'backup')
    await page.waitForURL('**/dashboard')
    await signOut(page)
    await signInWith(page, first[0]!, 'backup')
    await expect(page.getByTestId('second-factor-step').getByRole('alert')).toBeVisible()
    await expect(page).toHaveURL(/\/signin/)

    // New backup codes ask for a proof first, and replace the old set.
    await signInWith(page, first[1]!, 'backup')
    await page.waitForURL('**/dashboard')
    await page.goto('/en/security')
    await expect(async () => {
        if (!(await page.getByTestId('confirm-identity').isVisible()))
            await page.getByTestId('security-new-codes').click({ timeout: 2_000 })
        await expect(page.getByTestId('confirm-identity')).toBeVisible({ timeout: 4_000 })
    }).toPass()
    // Nothing is shown before the proof.
    await expect(page.getByTestId('security-backup-codes')).toHaveCount(0)
    await proveWithBackupCode(page, first[2]!)
    const second = await shownBackupCodes(page)
    expect(second).toHaveLength(10)
    expect(second.some((code) => first.includes(code))).toBe(false)
    await saveBackupCodes(page)

    // Removing asks what goes, then for a proof, and only then takes the app away.
    await page.getByTestId('security-remove').click()
    await expect(page.getByTestId('security-remove-body')).toBeVisible()
    await page.getByTestId('security-remove-confirm').click()
    await proveWithBackupCode(page, second[0]!)
    await expect(page.getByTestId('security-set-up')).toBeVisible()
    await expect(page.getByTestId('security-notice')).not.toBeEmpty()

    await backToApp(page)

    // As they began: signing in again asks for nothing more.
    await signOut(page)
    await startSignIn(page)
    await page.waitForURL('**/dashboard')
})
