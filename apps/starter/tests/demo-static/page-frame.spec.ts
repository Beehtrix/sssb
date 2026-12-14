import path from 'node:path'
import { expect, test } from '@playwright/test'
import { expectHomeLink, expectPageFrame, expectTeamLink } from '../page-frame'

/**
 * The page frame (`src/components/app-frame.tsx`) around a signed-in page, as the static demo renders it through
 * `DemoShell`'s `frame`. The server's spec of the same name checks the same parts, through the same `expectPageFrame`.
 */
const indexUrl = `file://${path.resolve(__dirname, '../../dist-demo/index.html')}`

test('the page frame shows the product, the tenant, the nav and the user menu, and no bell, and its nav reaches the team', async ({
    page,
}) => {
    await page.goto(indexUrl)
    await page.getByTestId('dashboard-link').click()
    await page.getByTestId('person-person-owner').click()
    await expectPageFrame(page)
    await expectTeamLink(page)
})

test("the header's product name links to the welcome route, and Tab reaches it", async ({ page }) => {
    await page.goto(indexUrl)
    await page.getByTestId('dashboard-link').click()
    await page.getByTestId('person-person-owner').click()
    await expectTeamLink(page)
    await expectHomeLink(page, {
        href: '#/',
        arrived: async () => {
            await expect(page).toHaveURL(/#\/$/)
            await expect(page.getByTestId('dashboard-link')).toBeVisible()
        },
    })
})

test('the security page is inside the page frame once signed in', async ({ page }) => {
    await page.goto(indexUrl)
    await page.getByTestId('dashboard-link').click()
    await page.getByTestId('person-person-owner').click()
    await page.getByTestId('user-menu').click()
    await page.getByTestId('menu-security').click()
    await expect(page.getByTestId('security-screen')).toBeVisible()
    // The frame's own parts (`expectPageFrame` also reads the dashboard's greeting, which this page does not show).
    const header = page.locator('[data-sssb-app-header]')
    await expect(header.getByTestId('active-tenant')).toBeVisible()
    await expect(header.getByTestId('user-menu')).toBeVisible()
    await expect(page.getByRole('navigation').getByTestId('nav-org')).toBeVisible()
    await expect(page.getByRole('main')).toHaveCount(1)
})
