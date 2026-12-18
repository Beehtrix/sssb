import path from 'node:path'
import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { openUserMenu } from '../page-frame'

/**
 * The security screen inside the app's own account page, in the static demo (safeinsights/sssb#650 and #652): `appRoute`
 * answers `security` for a signed-in person with `AccountPage` around the shell's screen (`kit.security`), so the
 * page has the app's one `main` and one heading, and the screen, embedded, brings neither. (A session pending a second
 * factor still gets the shell's own bare page, which the static second-factor specs walk.)
 */
const indexUrl = `file://${path.resolve(__dirname, '../../dist-demo/index.html')}`

async function openSecurity(page: Page, personId = 'person-admin') {
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto(indexUrl)
    await page.getByTestId('dashboard-link').click()
    await page.getByTestId(`person-${personId}`).click()
    await expect(page.getByTestId('signed-in-as')).toBeVisible()
    await openUserMenu(page)
    await page.getByTestId('menu-security').click()
    await expect(page.getByTestId('security-screen')).toBeVisible()
}

test('the security page is the app’s account page: one main, the app’s heading, the screen inside', async ({
    page,
}) => {
    await openSecurity(page)
    await expect(page.getByRole('main')).toHaveCount(1)
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1)
    await expect(page.getByTestId('account-heading')).toHaveText('Your account')
    await expect(page.getByTestId('account-page').getByTestId('security-screen')).toBeVisible()
    // Inside the app's frame, as for any page of a signed-in person.
    await expect(page.getByTestId('app-sidebar')).toBeVisible()
    const { violations } = await new AxeBuilder({ page })
        .withRules([
            'landmark-no-duplicate-main',
            'landmark-main-is-top-level',
            'page-has-heading-one',
            'heading-order',
        ])
        .analyze()
    expect(violations.map((violation) => violation.id)).toEqual([])
})

test('after a step, focus returns to the app’s heading, which the screen is told by its id', async ({ page }) => {
    await openSecurity(page)
    await page.getByTestId('security-set-up').click()
    await expect(page.getByTestId('security-secret')).toBeVisible()
    await page.getByTestId('security-cancel').click()
    await expect(page.getByTestId('security-set-up')).toBeVisible()
    await expect(page.getByTestId('account-heading')).toBeFocused()
})
