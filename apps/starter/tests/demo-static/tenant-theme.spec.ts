import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'

const indexUrl = `file://${path.resolve(__dirname, '../../dist-demo/index.html')}`

/** The theme the page is painted in: the primary color's filled shade and the default radius, as CSS reads them. */
const paintedTheme = (page: Page) =>
    page.evaluate(() => {
        const root = getComputedStyle(document.documentElement)
        const read = (name: string) => root.getPropertyValue(name).trim()
        return `${read('--mantine-primary-color-filled')} ${read('--mantine-radius-default')}`
    })

// Each tenant is a separately branded site: in the static demo, as on the server, becoming a person of another tenant
// re-themes the page, its color AND its radius, so Mantine's defaults cannot mask a theme that did not change.
test('becoming a person of another tenant re-themes the static demo', async ({ page }) => {
    await page.goto(indexUrl)
    await page.getByTestId('dashboard-link').click()
    await page.getByTestId('person-person-owner').click()
    const firstTenant = await page.getByTestId('active-tenant').textContent()
    const firstTheme = await paintedTheme(page)

    await page.getByTestId('simulator-pill').click()
    await page.getByTestId('people-person-other-tenant').click()
    await expect(page.getByTestId('active-tenant')).not.toHaveText(firstTenant ?? '')
    await expect.poll(() => paintedTheme(page)).not.toBe(firstTheme)

    // And back: the first tenant's theme returns with its person.
    await page.getByTestId('people-person-owner').click()
    await expect(page.getByTestId('active-tenant')).toHaveText(firstTenant ?? '')
    await expect.poll(() => paintedTheme(page)).toBe(firstTheme)
})
