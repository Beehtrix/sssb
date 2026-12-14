import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'

/**
 * A ticket's own page in the static demo (safeinsights/sssb#603): `appRoute` answers `#/tickets/<id>` for the team the
 * person acts in, so a link to a ticket survives a reload (the demo's world lives in the page, so a reload starts signed
 * out, and signing in at the address lands on the page), and another team's ticket reads as a missing one.
 *
 * The demo's ticket ids are `seed-ticket-<position in the seed>`, the same on every load. Which one is another team's is
 * read off the queue below, never assumed.
 */
const indexUrl = `file://${path.resolve(__dirname, '../../dist-demo/index.html')}`

/** Signs in at an address, as a visitor with a link does: the sign-in picker, then the page. */
async function signInAt(page: Page, hash: string, personId = 'person-admin') {
    // A new document, as a reload is: a change of the hash alone would keep the world, and the person signed in.
    await page.goto('about:blank')
    await page.goto(`${indexUrl}${hash}`)
    await page.getByTestId(`person-${personId}`).click()
}

test('a ticket page is the deep link a reload comes back to, scoped to the team the person acts in', async ({
    page,
}) => {
    await signInAt(page, '#/tickets/seed-ticket-0')
    await expect(page).toHaveURL(/#\/tickets\/seed-ticket-0$/)
    await expect(page.getByTestId('ticket-page')).toBeVisible()
    await expect(page.getByTestId('ticket-page-ref')).toHaveText('NW-1041')
    await expect(page.getByRole('main')).toHaveCount(1)
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1)
    // It is inside the app's frame, and the way back is the queue.
    await expect(page.getByTestId('user-menu')).toBeVisible()
    await page.getByTestId('ticket-back').click()
    await expect(page.getByTestId('tickets-card')).toBeVisible()
    // And the queue's own link opens it again.
    await page.getByTestId('ticket-link-NW-1041').click()
    await expect(page).toHaveURL(/#\/tickets\/seed-ticket-0$/)
    await expect(page.getByTestId('ticket-page-ref')).toHaveText('NW-1041')
})

test('a ticket that is missing shows the not-found screen, after sign-in at its address too', async ({ page }) => {
    await signInAt(page, '#/tickets/no-such-ticket')
    await expect(page).toHaveURL(/#\/tickets\/no-such-ticket$/)
    await expect(page.getByTestId('ticket-not-found')).toBeVisible()
    await expect(page.getByTestId('ticket-page')).toHaveCount(0)
    await expect(page.getByTestId('dashboard-link')).toHaveCount(0)
})

test('another team’s ticket reads as a missing one, whichever way the person got to the address', async ({ page }) => {
    // Read the other team's ticket off its own queue: signed in to the team that has it.
    await page.goto(indexUrl)
    await page.getByTestId('dashboard-link').click()
    await page.getByTestId('person-person-admin').click()
    await expect(page.getByTestId('tickets-card')).toBeVisible()
    await page.getByTestId('org-switcher').click()
    await page.getByTestId('org-switcher-item-platform').click()
    const link = page.getByTestId('ticket-link-NW-1040')
    await expect(link).toBeVisible()
    const href = (await link.getAttribute('href'))!
    expect(href).toMatch(/^#\/tickets\/seed-ticket-\d+$/)
    // The team has it...
    await link.click()
    await expect(page.getByTestId('ticket-page-ref')).toHaveText('NW-1040')
    // ...and the same address, once the person acts in another team, has nothing.
    await page.getByTestId('org-switcher').click()
    await page.getByTestId('org-switcher-item-frontline').click()
    await expect(page.getByTestId('ticket-not-found')).toBeVisible()
    await expect(page.getByTestId('ticket-page')).toHaveCount(0)

    // A reload starts signed out, and signing in at the address lands in the person's first team, which has no such ticket.
    await signInAt(page, href)
    await expect(page.getByTestId('ticket-not-found')).toBeVisible()
    // The other team's ticket reads as a missing one: the screen names no ticket and no team.
    await expect(page.getByTestId('ticket-not-found')).not.toContainText('NW-1040')
})
