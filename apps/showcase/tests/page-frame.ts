import { expect, type Page } from '@playwright/test'
import { welcome } from './catalog'

/**
 * The header's product name is a link home, reached by Tab from the top of the page, and following it goes home. The
 * server's spec and the static demo's both call this, so one list says what each host's header does; each host says
 * where home is (`href`: the server's dashboard, the demo's welcome route) and what the page shows there (`arrived`).
 * Call it on a page other than home, so that leaving is seen.
 */
export async function expectHomeLink(page: Page, { href, arrived }: { href: string; arrived: () => Promise<void> }) {
    const appName = welcome('en')['appName'] ?? ''
    expect(appName).toBeTruthy()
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

/**
 * The app's own entry in SSSB's user menu, and the touch size both hosts ask for (safeinsights/sssb#604): the team
 * entry sits before Sign out, the menu's rows and the bell are at least 44 px tall, and the entry leads to the team page.
 * Each host says what the page shows there (`arrived`).
 */
export async function expectAppMenuEntry(page: Page, { arrived }: { arrived: () => Promise<void> }) {
    const bell = await page.getByTestId('notification-bell').boundingBox()
    expect(bell?.height ?? 0).toBeGreaterThanOrEqual(44)
    expect(bell?.width ?? 0).toBeGreaterThanOrEqual(44)
    await openUserMenu(page)
    const rows = page.getByRole('menuitem')
    const ids = await rows.evaluateAll((items) => items.map((item) => item.getAttribute('data-testid')))
    expect(ids.indexOf('menu-team')).toBeGreaterThanOrEqual(0)
    expect(ids.indexOf('menu-team')).toBe(ids.indexOf('menu-signout') - 1)
    for (const id of ['menu-team', 'menu-signout']) {
        const box = await page.getByTestId(id).boundingBox()
        expect(box?.height ?? 0, id).toBeGreaterThanOrEqual(44)
    }
    await page.getByTestId('menu-team').click()
    await arrived()
}
