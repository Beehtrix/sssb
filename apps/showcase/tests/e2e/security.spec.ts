import { expect, test, type Page } from '@playwright/test'
import { clickUserMenuItem } from '../page-frame'
import { TOTP_PERIOD_SECONDS, totpCode } from '@sssb/kit/testing/e2e'

/**
 * A person sets up an authenticator app from the security page, signs in with a code and with a backup code, replaces
 * the backup codes and removes the app: every sensitive change asks for a proof first, and the person ends as they began.
 *
 * Codes are made from the secret the setup screen shows, with the same pure module the simulated provider checks them
 * with. The provider accepts a code once and only for a step later than the last it took, so the sign-in's code is the
 * NEXT step's (within the one step either way it allows) and no step of this spec waits for the clock. Wrong codes count
 * towards a lockout of five minutes, so this spec gives none: the one refusal it looks for is a backup code used a second time.
 */
const PERSON = 'person-guest'

const codeField = (page: Page) => page.locator('[data-testid="second-factor-step"] input[name="code"]')

async function startSignIn(page: Page) {
    await page.goto('/en/signin')
    await page.getByTestId(`person-${PERSON}`).click()
}

async function signOut(page: Page) {
    await clickUserMenuItem(page, 'menu-signout')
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

/**
 * What the clean-up needs if the walk stops part-way: whether the person may still have the app, its secret, the last
 * time step a code from it was used at (the provider takes each step once), and backup codes known to be unused.
 * `person-guest` is also picked by the destructive project's access-gates spec, and a retry of this one picks them
 * again: either would meet the second step.
 */
const left = { enrolled: false, secret: '', lastStep: -1, unused: [] as string[] }
/** A backup code, taken off the unused list as it is used. */
const use = (code: string) => {
    left.unused = left.unused.filter((unused) => unused !== code)
    return code
}
const PERIOD_MS = TOTP_PERIOD_SECONDS * 1000
/** A code from the app for a step the provider has not taken yet (one step ahead at most), waiting for the clock if it must. */
async function appCode(page: Page, earliestMs = Date.now()): Promise<string> {
    const step = Math.max(Math.floor(earliestMs / PERIOD_MS), left.lastStep + 1)
    while (Math.floor(Date.now() / PERIOD_MS) + 1 < step) await page.waitForTimeout(1_000)
    left.lastStep = step
    return totpCode(left.secret, step * PERIOD_MS)
}

test.afterEach(async ({ page }) => {
    if (!left.enrolled) return
    left.enrolled = false
    // Signed out on this browser, then in again as the person: with a backup code known to be unused, else the app.
    await page.context().clearCookies()
    await startSignIn(page)
    const step = page.getByTestId('second-factor-step')
    await expect(step.or(page.getByTestId('user-menu'))).toBeVisible()
    // Signed in with no second step: the app was never turned on, and there is nothing to remove.
    if (!(await step.isVisible())) return
    const backup = left.unused[0]
    if (backup) await page.getByTestId('second-factor-choose-backup').click()
    await codeField(page).fill(backup ? use(backup) : await appCode(page))
    await codeField(page).press('Enter')
    await page.waitForURL('**/dashboard')
    await page.goto('/en/security')
    // A button pressed before the page is interactive does nothing: press Remove until it asks what goes.
    await expect(async () => {
        if (!(await page.getByTestId('security-remove-body').isVisible()))
            await page.getByTestId('security-remove').click({ timeout: 2_000 })
        await expect(page.getByTestId('security-remove-body')).toBeVisible({ timeout: 4_000 })
    }).toPass()
    await page.getByTestId('security-remove-confirm').click()
    const proof = left.unused[0]
    if (proof) {
        await proveWithBackupCode(page, use(proof))
    } else {
        await expect(page.getByTestId('confirm-identity')).toBeVisible()
        await page.getByTestId('confirm-identity-code').fill(await appCode(page))
        await page.getByTestId('confirm-identity-code').press('Enter')
    }
    await expect(page.getByTestId('security-set-up')).toBeVisible()
})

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
    await clickUserMenuItem(page, 'menu-security')
    await page.waitForURL('**/en/security')
    // The page is framed for a person who is signed in: the app's header, and its user menu, are there.
    await expect(page.getByTestId('user-menu')).toBeVisible()
    await expect(page.locator('[data-sssb-app-header]')).toBeVisible()
    // It is the app's own account page: one main and one heading, the app's, with the screen embedded inside.
    await expect(page.getByRole('main')).toHaveCount(1)
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1)
    await expect(page.getByTestId('account-heading')).toHaveText('Your account')
    await expect(page.getByTestId('account-page').getByTestId('security-screen')).toBeVisible()

    // Setting up shows the secret; its code, from the app, turns it on. The Set up button can be pressed before the page
    // is interactive and then does nothing, so it is pressed again until the secret is there.
    const secretText = page.getByTestId('security-secret')
    await expect(async () => {
        if (!(await secretText.isVisible())) await page.getByTestId('security-set-up').click({ timeout: 2_000 })
        await expect(secretText).toBeVisible({ timeout: 4_000 })
    }).toPass()
    const secret = (await secretText.textContent())!.trim()
    expect(secret).toMatch(/^[A-Z2-7]{32}$/)
    // From here the person may have the app: the clean-up removes it if the walk stops.
    left.secret = secret
    left.enrolled = true
    await page.getByTestId('security-code').fill(await appCode(page))
    await page.getByTestId('security-code').press('Enter')

    // The backup codes are shown once.
    const first = await shownBackupCodes(page)
    left.unused = [...first]
    expect(first).toHaveLength(10)
    await saveBackupCodes(page)
    await expect(page.getByTestId('security-remove')).toBeVisible()

    // Signing out and in again asks for a code: no code, no session. The framed page signs out from its own menu.
    await signOut(page)
    await startSignIn(page)
    await expect(page.getByTestId('second-factor-step')).toBeVisible()
    await expect(page).toHaveURL(/\/signin/)
    await signInWith(page, await appCode(page, Date.now() + PERIOD_MS))
    await page.waitForURL('**/dashboard')

    // A backup code signs in once. The first is typed by the demo's fill, which types the first code the person wrote
    // down, as the panel showed it.
    await signOut(page)
    await startSignIn(page)
    await expect(page.getByTestId('second-factor-step')).toBeVisible()
    await page.getByTestId('second-factor-choose-backup').click()
    await page.getByTestId('demo-fill-backup-code').click()
    await expect(codeField(page)).toHaveValue(use(first[0]!))
    await codeField(page).press('Enter')
    await page.waitForURL('**/dashboard')
    await signOut(page)
    await signInWith(page, first[0]!, 'backup')
    await expect(page.getByTestId('second-factor-step').getByRole('alert')).toBeVisible()
    await expect(page).toHaveURL(/\/signin/)

    // New backup codes ask for a proof first, and replace the old set.
    await signInWith(page, use(first[1]!), 'backup')
    await page.waitForURL('**/dashboard')
    await page.goto('/en/security')
    await expect(async () => {
        if (!(await page.getByTestId('confirm-identity').isVisible()))
            await page.getByTestId('security-new-codes').click({ timeout: 2_000 })
        await expect(page.getByTestId('confirm-identity')).toBeVisible({ timeout: 4_000 })
    }).toPass()
    // Nothing is shown before the proof.
    await expect(page.getByTestId('security-backup-codes')).toHaveCount(0)
    // The renewal replaces the whole set once the proof is taken: none of the first set is known to work after it.
    const proofCode = use(first[2]!)
    left.unused = []
    await proveWithBackupCode(page, proofCode)
    const second = await shownBackupCodes(page)
    left.unused = [...second]
    expect(second).toHaveLength(10)
    expect(second.some((code) => first.includes(code))).toBe(false)
    await saveBackupCodes(page)

    // Removing asks what goes, then for a proof, and only then takes the app away.
    await page.getByTestId('security-remove').click()
    await expect(page.getByTestId('security-remove-body')).toBeVisible()
    await page.getByTestId('security-remove-confirm').click()
    await proveWithBackupCode(page, use(second[0]!))
    await expect(page.getByTestId('security-set-up')).toBeVisible()
    left.enrolled = false
    await expect(page.getByTestId('security-notice')).not.toBeEmpty()

    await backToApp(page)

    // As they began: signing in again asks for nothing more.
    await signOut(page)
    await startSignIn(page)
    await page.waitForURL('**/dashboard')
})
