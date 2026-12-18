import path from 'node:path'
import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { clickUserMenuItem, expectAppMenuEntry, expectHomeLink } from '../page-frame'

/**
 * The showcase's sidebar frame (`src/components/app-frame.tsx`) in the static demo: the nav in a column from the `md`
 * breakpoint up, and below it a burger that opens the nav in a drawer. The operators' entry is the app's own nav's, as
 * on the server, and it leads to the operators' page.
 */
const indexUrl = `file://${path.resolve(__dirname, '../../dist-demo/index.html')}`

/**
 * The frame's own accessibility: one landmark of each kind, every button named, the drawer named. Run on these rules
 * alone, since the static demo's own badge (outside the frame) has findings of its own.
 */
async function expectFrameAccessible(page: Page) {
    const { violations } = await new AxeBuilder({ page })
        .withRules([
            'aria-dialog-name',
            'button-name',
            'landmark-banner-is-top-level',
            'landmark-main-is-top-level',
            'landmark-no-duplicate-banner',
            'landmark-no-duplicate-main',
            'landmark-unique',
            'link-name',
        ])
        .analyze()
    expect(violations.map((violation) => violation.id)).toEqual([])
}

async function signIn(page: Page, personId: string) {
    await page.goto(indexUrl)
    await page.getByTestId('dashboard-link').click()
    await page.getByTestId(`person-${personId}`).click()
    await expect(page.getByTestId('signed-in-as')).toBeVisible()
}

test('the nav sits in a sidebar, and an operator reaches the personal-data page from it', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await signIn(page, 'person-operator')
    const sidebar = page.getByTestId('app-sidebar')
    await expect(sidebar.getByTestId('nav-dashboard')).toBeVisible()
    await expect(sidebar.getByTestId('nav-org')).toBeVisible()
    await expect(page.getByRole('navigation')).toHaveCount(1)
    await expect(page.getByRole('main')).toHaveCount(1)
    await expectFrameAccessible(page)
    await sidebar.getByTestId('nav-personal-data').click()
    await expect(page).toHaveURL(/#\/personal-data$/)
    await expect(page.getByTestId('personal-data-find')).toBeVisible()
})

test("the user menu holds the app's own entry, and its rows and the bell take a finger", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await signIn(page, 'person-admin')
    await expectAppMenuEntry(page, { arrived: () => expect(page).toHaveURL(/#\/org$/) })
})

test('below the breakpoint the nav folds into a drawer the burger opens', async ({ page }) => {
    await page.setViewportSize({ width: 600, height: 800 })
    await signIn(page, 'person-admin')
    await expect(page.getByTestId('app-sidebar')).toBeHidden()
    const burger = page.getByTestId('app-menu-burger')
    await expect(burger).toHaveAttribute('aria-expanded', 'false')
    await burger.click()
    await expect(burger).toHaveAttribute('aria-expanded', 'true')
    await expectFrameAccessible(page)
    const drawer = page.getByTestId('app-drawer-nav')
    await drawer.getByTestId('nav-org').click()
    await expect(page).toHaveURL(/#\/org$/)
    await expect(drawer).toBeHidden()
})

test('an open drawer closes when the window widens to the sidebar layout, and stays closed when it narrows again', async ({
    page,
}) => {
    await page.setViewportSize({ width: 600, height: 800 })
    await signIn(page, 'person-admin')
    await page.getByTestId('app-menu-burger').click()
    await expect(page.getByTestId('app-drawer-nav')).toBeVisible()
    await page.setViewportSize({ width: 1280, height: 800 })
    await expect(page.getByTestId('app-drawer-nav')).toBeHidden()
    await expect(page.getByTestId('app-sidebar')).toBeVisible()
    // Narrow again: the drawer stays closed until the burger opens it. The sidebar hides by CSS at once, but the frame
    // hears the breakpoint a moment later, so give it that moment before asserting what must stay true.
    await page.setViewportSize({ width: 600, height: 800 })
    await expect(page.getByTestId('app-sidebar')).toBeHidden()
    await page.waitForTimeout(500)
    await expect(page.getByTestId('app-drawer-nav')).toBeHidden()
    await expect(page.getByTestId('app-menu-burger')).toHaveAttribute('aria-expanded', 'false')
})

test("the header's product name links to the welcome route, and Tab reaches it", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await signIn(page, 'person-admin')
    await page.getByTestId('app-sidebar').getByTestId('nav-org').click()
    await expect(page).toHaveURL(/#\/org$/)
    await expectHomeLink(page, {
        href: '#/',
        arrived: async () => {
            await expect(page).toHaveURL(/#\/$/)
            await expect(page.getByTestId('dashboard-link')).toBeVisible()
        },
    })
})

test('the security page is inside the sidebar frame once signed in, with one landmark of each kind', async ({
    page,
}) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await signIn(page, 'person-admin')
    await clickUserMenuItem(page, 'menu-security')
    await expect(page.getByTestId('security-screen')).toBeVisible()
    await expect(page.getByTestId('app-sidebar')).toBeVisible()
    await expect(page.getByTestId('user-menu')).toBeVisible()
    await expect(page.getByRole('main')).toHaveCount(1)
    await expectFrameAccessible(page)
})
