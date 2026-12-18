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

/**
 * Opens the user menu once React has hydrated the header. A press before hydration reaches no handler and opens
 * nothing, and `next dev` compiles a page on its first visit, which under load takes seconds: so it presses again until
 * the menu is open, rather than pressing once and waiting. It presses only while the trigger says the menu is closed
 * (`aria-expanded`), since a press on an opening menu closes it, and it waits as long as the test allows.
 */
export async function openUserMenu(page: Page) {
    const trigger = page.getByTestId('user-menu')
    const menu = page.getByRole('menu').filter({ has: page.getByTestId('menu-signout') })
    await expect(async () => {
        if (await menu.isVisible()) return
        if ((await trigger.getAttribute('aria-expanded')) !== 'true') await trigger.click({ timeout: 2_000 })
        await expect(menu).toBeVisible({ timeout: 2_000 })
    }).toPass()
}
