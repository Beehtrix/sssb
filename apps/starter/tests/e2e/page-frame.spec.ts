import { expect, test, type Page } from '@playwright/test'
import {
    clickUserMenuItem,
    expectFrameParts,
    expectHomeLink,
    expectPageFrame,
    expectTeamLink,
    openUserMenu,
} from '../page-frame'
import { seedPeople } from '../people'

/** Waits until React has attached its handlers: the user menu opens only then, and a press earlier is the plain link's. */
async function hydrated(page: Page) {
    await openUserMenu(page)
    await expect(page.getByTestId('menu-security')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('menu-security')).toBeHidden()
}

/**
 * The page frame (`src/components/app-frame.tsx`) around a signed-in page, as the server renders it. The static demo's
 * spec of the same name checks the same parts, through the same `expectPageFrame`.
 */
test('the page frame shows the product, the tenant, the nav and the user menu, and no bell, and its nav reaches the team', async ({
    page,
}) => {
    await page.goto('/en/signin')
    await page.getByTestId(`person-${seedPeople.teamAdmin.id}`).click()
    await page.waitForURL('**/dashboard')
    await expectPageFrame(page)
    await expectTeamLink(page)
})

test('the security page, opened from the user menu, is inside the page frame', async ({ page }) => {
    await page.goto('/en/signin')
    await page.getByTestId(`person-${seedPeople.teamAdmin.id}`).click()
    await page.waitForURL('**/dashboard')
    await clickUserMenuItem(page, 'menu-security')
    await page.waitForURL('**/en/security')
    await expect(page.getByTestId('security-screen')).toBeVisible()
    await expectFrameParts(page)
})

test("the header's product name links to the dashboard, and Tab reaches it", async ({ page }) => {
    await page.goto('/en/signin')
    await page.getByTestId(`person-${seedPeople.teamAdmin.id}`).click()
    await page.waitForURL('**/dashboard')
    await expectTeamLink(page)
    await hydrated(page)
    // The page's memory, which a page load would lose: the name goes home through the app's router (#738).
    await page.evaluate(() => ((window as unknown as { homeKept?: boolean }).homeKept = true))
    await expectHomeLink(page, {
        href: '/en/dashboard',
        arrived: async () => {
            await page.waitForURL('**/dashboard')
            expect(await page.evaluate(() => (window as unknown as { homeKept?: boolean }).homeKept)).toBe(true)
            await expect(page.getByTestId('signed-in-as')).toBeVisible()
        },
    })
})

test("the header's product name opens in a new tab with the modifier key, and the page stays", async ({ page }) => {
    await page.goto('/en/signin')
    await page.getByTestId(`person-${seedPeople.teamAdmin.id}`).click()
    await page.waitForURL('**/dashboard')
    await page.goto('/en/org')
    await hydrated(page)
    const link = page.locator('[data-sssb-app-header] [data-part="appName"] a')
    const opened = page.context().waitForEvent('page')
    await link.click({ modifiers: ['ControlOrMeta'] })
    await (await opened).waitForURL('**/en/dashboard')
    await expect(page).toHaveURL(/\/en\/org$/)
})
