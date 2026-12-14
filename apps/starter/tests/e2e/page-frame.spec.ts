import { expect, test } from '@playwright/test'
import { expectFrameParts, expectHomeLink, expectPageFrame, expectTeamLink } from '../page-frame'

/**
 * The page frame (`src/components/app-frame.tsx`) around a signed-in page, as the server renders it. The static demo's
 * spec of the same name checks the same parts, through the same `expectPageFrame`.
 */
test('the page frame shows the product, the tenant, the nav and the user menu, and no bell, and its nav reaches the team', async ({
    page,
}) => {
    await page.goto('/en/signin')
    await page.getByTestId('person-person-owner').click()
    await page.waitForURL('**/dashboard')
    await expectPageFrame(page)
    await expectTeamLink(page)
})

test('the security page, opened from the user menu, is inside the page frame', async ({ page }) => {
    await page.goto('/en/signin')
    await page.getByTestId('person-person-owner').click()
    await page.waitForURL('**/dashboard')
    await page.getByTestId('user-menu').click()
    await page.getByTestId('menu-security').click()
    await page.waitForURL('**/en/security')
    await expect(page.getByTestId('security-screen')).toBeVisible()
    await expectFrameParts(page)
})

test("the header's product name links to the dashboard, and Tab reaches it", async ({ page }) => {
    await page.goto('/en/signin')
    await page.getByTestId('person-person-owner').click()
    await page.waitForURL('**/dashboard')
    await expectTeamLink(page)
    await expectHomeLink(page, {
        href: '/en/dashboard',
        arrived: async () => {
            await page.waitForURL('**/dashboard')
            await expect(page.getByTestId('signed-in-as')).toBeVisible()
        },
    })
})
