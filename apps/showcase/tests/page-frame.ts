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
