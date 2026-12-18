import { expect, type Page } from '@playwright/test'
import { welcome } from './catalog'

/**
 * What the page frame (`src/components/app-frame.tsx`) shows around a signed-in page. The server's spec and the static
 * demo's both call this, so a change to the frame changes one list: one component lays out both hosts, and this checks
 * that each host hands it the same parts.
 */
export async function expectPageFrame(page: Page) {
    await expectFrameParts(page)
    await expect(page.getByTestId('signed-in-as')).toBeVisible()
}

/** The frame's own parts, which every framed page shows, the dashboard's greeting aside. */
export async function expectFrameParts(page: Page) {
    const appName = welcome('en')['appName']
    expect(appName).toBeTruthy()
    const header = page.locator('[data-sssb-app-header]')
    await expect(header.locator('[data-part="appName"]')).toHaveText(appName ?? '')
    await expect(header.getByTestId('active-tenant')).toBeVisible()
    await expect(header.getByTestId('user-menu')).toBeVisible()
    // The nav's links, wherever the frame lays them out: in the header, or in a sidebar. At a width where the frame
    // shows its nav: a frame that hides it below a breakpoint (behind a burger, say) has no visible `nav` there.
    const nav = page.getByRole('navigation')
    await expect(nav).toHaveCount(1)
    await expect(nav.getByTestId('nav-dashboard')).toBeVisible()
    await expect(nav.getByTestId('nav-org')).toBeVisible()
    // The bell, where a person sees the notices SSSB sends them (a ready copy of their data).
    await expect(page.getByTestId('notification-bell')).toBeVisible()
}

/** The nav's Team link leads to the team page, in whichever host the page is. */
export async function expectTeamLink(page: Page) {
    await page.getByTestId('nav-org').click()
    await expect(page.getByTestId('member-table')).toBeVisible()
}

/**
 * The header's product name is a link home, reached by Tab from the top of the page, and following it goes home. Each
 * host says where home is (`href`: the server's dashboard, the demo's welcome route) and what the page shows there
 * (`arrived`). Call it on a page other than home, so that leaving is seen.
 */
export async function expectHomeLink(page: Page, { href, arrived }: { href: string; arrived: () => Promise<void> }) {
    const appName = welcome('en')['appName'] ?? ''
    const link = page.locator('[data-sssb-app-header] [data-part="appName"] a')
    await expect(link).toHaveText(appName)
    await expect(link).toHaveAttribute('href', href)
    // Sequential focus starts at the top of the page, wherever the last click left it.
    await page.evaluate(() => {
        document.body.tabIndex = -1
        document.body.focus()
        document.body.removeAttribute('tabindex')
    })
    for (let tabs = 0; tabs < 25; tabs += 1) {
        if (await link.evaluate((element) => element === document.activeElement)) break
        await page.keyboard.press('Tab')
    }
    await expect(link).toBeFocused()
    await page.keyboard.press('Enter')
    await arrived()
}

/** One try at opening the user menu: a press only while the trigger says it is closed, then up to 2 s for the menu. */
async function openUserMenuOnce(page: Page) {
    const trigger = page.getByTestId('user-menu')
    const menu = page.getByRole('menu').filter({ has: page.getByTestId('menu-signout') })
    if (await menu.isVisible()) return
    if ((await trigger.getAttribute('aria-expanded')) !== 'true') await trigger.click({ timeout: 2_000 })
    await expect(menu).toBeVisible({ timeout: 2_000 })
}

/**
 * Opens the user menu once React has hydrated the header. A press before hydration reaches no handler and opens
 * nothing, and `next dev` compiles a page on its first visit, which under load takes seconds: so it presses again until
 * the menu is open, rather than pressing once and waiting. It presses only while the trigger says the menu is closed
 * (`aria-expanded`), since a press on an opening menu closes it, and it waits as long as the test allows.
 */
export async function openUserMenu(page: Page) {
    await expect(() => openUserMenuOnce(page)).toPass()
}

/**
 * Opens the user menu and presses one of its entries (`menu-signout`, `menu-security`), as one step that is tried again
 * whole: the menu can close between the two (the frame mounts again when the session changes, as it does after a
 * second factor is set up), and pressing an entry of a menu that has closed waits for it forever.
 */
export async function clickUserMenuItem(page: Page, testId: string) {
    await expect(async () => {
        await openUserMenuOnce(page)
        await page.getByTestId(testId).click({ timeout: 5_000 })
    }).toPass()
}
