import path from 'node:path'
import { expect, test } from '@playwright/test'
import { ports } from '../../config/ports'
import { clickUserMenuItem, expectFrameParts, expectHomeLink, expectPageFrame, expectTeamLink } from '../page-frame'
import { seedPeople } from '../people'

/**
 * The page frame (`src/components/app-frame.tsx`) around a signed-in page, as the static demo renders it through
 * `DemoShell`'s `frame`. The server's spec of the same name checks the same parts, through the same `expectPageFrame`.
 */
const indexUrl = `file://${path.resolve(__dirname, '../../dist-demo/index.html')}`

test('the page frame shows the product, the tenant, the bell, the nav and the user menu, and its nav reaches the team', async ({
    page,
}) => {
    await page.goto(indexUrl)
    await page.getByTestId('dashboard-link').click()
    await page.getByTestId(`person-${seedPeople.teamAdmin.id}`).click()
    await expectPageFrame(page)
    await expectTeamLink(page)
})

test("the header's product name links to the welcome route, and Tab reaches it", async ({ page }) => {
    await page.goto(indexUrl)
    await page.getByTestId('dashboard-link').click()
    await page.getByTestId(`person-${seedPeople.teamAdmin.id}`).click()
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
    await page.getByTestId(`person-${seedPeople.teamAdmin.id}`).click()
    await clickUserMenuItem(page, 'menu-security')
    await expect(page.getByTestId('security-screen')).toBeVisible()
    // The frame's own parts, as on every framed page (`expectPageFrame` also reads the dashboard's greeting).
    await expectFrameParts(page)
    await expect(page.getByRole('main')).toHaveCount(1)
})

test("the profile offers no copy of a person's data where the app keeps no storage, as its deployment makes none", async ({
    page,
}) => {
    test.skip(ports.storage !== 'none', 'the app keeps storage: the next test makes the copy')
    await page.goto(indexUrl)
    await page.getByTestId('dashboard-link').click()
    await page.getByTestId(`person-${seedPeople.teamAdmin.id}`).click()
    await clickUserMenuItem(page, 'menu-profile')
    await expect(page.getByTestId('your-data-erase-open')).toBeVisible()
    await expect(page.getByTestId('your-data-export-request')).toHaveCount(0)
})

test("a person's ready copy of their data shows in the bell, linked to the profile", async ({ page }) => {
    test.skip(ports.storage === 'none', 'the app keeps no storage, so the demo makes no copy: the test before says so')
    await page.goto(indexUrl)
    await page.getByTestId('dashboard-link').click()
    await page.getByTestId(`person-${seedPeople.teamAdmin.id}`).click()
    await clickUserMenuItem(page, 'menu-profile')
    // The static demo makes a copy at once, and tells the person as the server's tick does.
    await page.getByTestId('your-data-export-request').click()
    await expect(page.getByTestId('your-data-export-download')).toBeVisible()
    await page.getByTestId('notification-bell').click()
    await expect(page.locator('[data-testid="notification-link"][href="#/profile"]').first()).toBeVisible()
})
