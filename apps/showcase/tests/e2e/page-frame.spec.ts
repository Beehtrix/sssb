import { expect, test } from '@playwright/test'
import { expectHomeLink } from '../page-frame'

/**
 * The page frame (`src/components/app-frame.tsx`) around a signed-in page, as the server renders it. The static demo's
 * spec of the same name (`tests/demo-static/page-frame.spec.ts`) checks the same header link, through the same
 * `expectHomeLink`.
 */
test("the header's product name links to the dashboard, and Tab reaches it", async ({ page }) => {
    await page.goto('/en/signin')
    await page.getByTestId('person-person-admin').click()
    await page.waitForURL('**/dashboard')
    await page.goto('/en/org')
    await expect(page.getByTestId('active-tenant')).toBeVisible()
    await expectHomeLink(page, {
        href: '/en/dashboard',
        arrived: async () => {
            await page.waitForURL('**/dashboard')
            await expect(page.getByTestId('tickets-card')).toBeVisible()
        },
    })
})
