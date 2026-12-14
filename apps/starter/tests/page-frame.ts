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
    // No bell: this app's server shows no notifications yet.
    await expect(page.getByTestId('notification-bell')).toHaveCount(0)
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
