import { expect, test } from '@playwright/test'
import { pickOrg } from './support/org-switcher'
import { signInAs } from './support/people'

/**
 * A ticket's own page, as the server serves it (safeinsights/sssb#603): the queue's link opens it, the page shows the
 * ticket, and every address that is not a ticket of the active team gets the same answer, 404: a ticket that does not
 * exist, one that is another team's, and an id that is no id. The static demo's spec of the same name
 * (`tests/demo-static/ticket-page.spec.ts`) holds the same promise for its twin.
 */
test('the queue links to a ticket’s page, which shows it, and another team’s ticket is not found', async ({ page }) => {
    await signInAs(page, 'person-admin')
    await pickOrg(page, 'frontline')
    const subject = `ticket-page-${Date.now()}`
    const created = await page.request.post('/api/tickets', { data: { subject, body: 'Smoke, again.' } })
    expect(created.status()).toBe(201)
    const { ticket } = (await created.json()) as { ticket: { id: string; ref: string } }

    // From the queue to the page.
    await page.goto('/en/dashboard')
    await page.getByTestId(`ticket-link-${ticket.ref}`).click()
    await page.waitForURL(`**/en/tickets/${ticket.id}`)
    await expect(page.getByTestId('ticket-page-title')).toContainText(subject)
    await expect(page.getByTestId('ticket-page-body')).toHaveText('Smoke, again.')
    // Inside the app's frame, with the one main the page brings.
    await expect(page.locator('[data-sssb-app-header]')).toBeVisible()
    await expect(page.getByRole('main')).toHaveCount(1)
    await page.getByTestId('ticket-back').click()
    await page.waitForURL('**/en/dashboard')

    // Acting in the team's sibling, the same address has no ticket, and says nothing else.
    await pickOrg(page, 'platform')
    const foreign = await page.goto(`/en/tickets/${ticket.id}`)
    expect(foreign?.status()).toBe(404)
    const missing = await page.goto('/en/tickets/00000000-0000-4000-8000-000000000000')
    expect(missing?.status()).toBe(404)
    const noId = await page.goto('/en/tickets/seed-ticket-0')
    expect(noId?.status()).toBe(404)
    await expect(page.getByTestId('ticket-page')).toHaveCount(0)
    // The answer is the app's own, translated screen, inside its frame, with the way back to the queue.
    await expect(page.getByTestId('ticket-not-found')).toBeVisible()
    await expect(page.locator('[data-sssb-app-header]')).toBeVisible()
    await expect(page.getByRole('main')).toHaveCount(1)
    await page.getByTestId('ticket-back').click()
    await page.waitForURL('**/en/dashboard')
})

test('a signed-out visitor is sent to sign in, whatever the address names', async ({ page }) => {
    await page.goto('/en/tickets/00000000-0000-4000-8000-000000000000')
    await page.waitForURL('**/en/signin')
})
