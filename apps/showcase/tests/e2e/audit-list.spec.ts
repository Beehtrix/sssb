import { expect, type Page, test } from '@playwright/test'
import { pickOrg } from './support/org-switcher'
import { signInAs } from './support/people'
import { coldRoute, slowerOnDev } from './support/budgets'

/** The page size the list asks for when the route is told none (`AUDIT_LIST_PAGE_SIZE`). */
const AUDIT_LIST_PAGE_SIZE = 50

/**
 * The team's activity (@sssb/kit/server-lib/audit-list, safeinsights/sssb#473, #465), end to end through the real
 * stack: a write through the product API, then the page, its filters and search, `GET /api/audit` and RLS on pglite.
 *
 * The world is shared and other specs write to the same team, so every assertion is about a ticket this spec made, by
 * its own reference, or about properties.
 */

/** Opens a ticket in the current team and hands it to Sam, through the product's own routes. */
async function assignedTicket(page: Page, subject: string): Promise<string> {
    const created = await page.request.post('/api/tickets', { data: { subject, body: '' } })
    expect(created.status()).toBe(201)
    const { ticket } = (await created.json()) as { ticket: { id: string; ref: string } }
    const assigned = await page.request.patch(`/api/tickets/${ticket.id}`, { data: { assigneeUserId: 'person-staff' } })
    expect(assigned.ok()).toBe(true)
    return ticket.ref
}

/** Each row on screen as its text, newest first. */
const rows = (page: Page) => page.getByTestId('audit-list-row')

test('an admin sees an assignment with the ticket and the assignee, and filters and searches for it', async ({
    page,
}) => {
    // The first test to open the page compiles its routes on `next dev`.
    slowerOnDev(120_000)
    await signInAs(page, 'person-admin')
    await pickOrg(page, 'frontline')
    const subject = `Activity audit ${Date.now()}`
    const ref = await assignedTicket(page, subject)

    await page.goto('/en/org')
    await page.getByTestId('org-activity-link').click()
    await page.waitForURL('**/org/activity')
    const assignment = rows(page).filter({ hasText: ref }).filter({ hasText: 'assigned a ticket' })
    await expect(assignment).toHaveCount(1, { timeout: coldRoute(30_000) })
    // The line names who did it and the ticket's reference with whom it was handed to then.
    await expect(assignment).toContainText('Dana Okoye')
    await expect(assignment.getByTestId('audit-list-link')).toContainText(`${ref} · Sam Rivera`)

    // The group filter narrows to the desk's tickets.
    await page.getByTestId('audit-list-group').selectOption('tickets')
    await page.getByTestId('audit-list-apply').click()
    await page.waitForURL('**group=tickets')
    await expect(assignment).toHaveCount(1, { timeout: coldRoute(30_000) })
    for (const action of await rows(page).evaluateAll((nodes) => nodes.map((n) => n.getAttribute('data-action'))))
        expect(action?.startsWith('ticket.')).toBe(true)

    // The search finds it by the ticket's own subject, which no audit row holds.
    await page.getByTestId('audit-list-search').fill(subject)
    await page.getByTestId('audit-list-apply').click()
    await page.waitForURL('**q=**')
    await expect(rows(page).filter({ hasText: ref })).toHaveCount(2, { timeout: coldRoute(30_000) })
    await expect(rows(page)).toHaveCount(2)

    // The filters live in the URL: a reload keeps them.
    await page.reload()
    await expect(page.getByTestId('audit-list-search')).toHaveValue(subject)
    await expect(rows(page)).toHaveCount(2, { timeout: coldRoute(30_000) })
})

test('Next shows the next page without repeating a row, a reload keeps it, and Back returns to the first', async ({
    page,
}) => {
    test.slow()
    await signInAs(page, 'person-admin')
    // The platform team, whose queue no other spec walks to its end: more tickets than one page of the activity holds.
    await pickOrg(page, 'platform')
    const marker = `Paged activity ${Date.now()}`
    for (let index = 0; index < 51; index++) {
        const created = await page.request.post('/api/tickets', { data: { subject: `${marker} ${index}`, body: '' } })
        expect(created.status()).toBe(201)
    }
    // Search resolves the person's name to their id: every row is theirs.
    await page.goto('/en/org/activity?q=Dana%20Okoye')
    await expect(rows(page).first()).toContainText('Dana Okoye', { timeout: coldRoute(30_000) })

    await page.goto('/en/org/activity')
    await expect(rows(page)).toHaveCount(AUDIT_LIST_PAGE_SIZE, { timeout: coldRoute(30_000) })
    const refs = () => page.getByTestId('audit-list-link').allInnerTexts()
    const first = await refs()
    await expect(page.getByTestId('audit-list-previous')).toHaveAttribute('aria-disabled', 'true')
    await page.getByTestId('audit-list-next').click()
    await page.waitForURL(/\/org\/activity\?cursor=/)
    const second = page.url()
    await expect(page.getByTestId('audit-list-previous')).toHaveAttribute('aria-disabled', 'false', {
        timeout: coldRoute(30_000),
    })
    const next = await refs()
    expect(next.length).toBeGreaterThan(0)
    // Each ticket was opened once, so a page that repeated one would repeat a ticket's line.
    for (const ref of next) expect(first).not.toContain(ref)

    // The page is the URL's: a reload shows the same rows.
    await page.reload()
    await expect(page.getByTestId('audit-list-previous')).toHaveAttribute('aria-disabled', 'false', {
        timeout: coldRoute(30_000),
    })
    await expect.poll(refs, { timeout: coldRoute(30_000) }).toEqual(next)
    expect(page.url()).toBe(second)

    // Back returns to the first page, and Forward to the second.
    await page.goBack()
    await page.waitForURL(/\/org\/activity$/)
    await expect.poll(refs, { timeout: coldRoute(30_000) }).toEqual(first)
    await page.goForward()
    await page.waitForURL(/\/org\/activity\?cursor=/)
    await expect.poll(refs, { timeout: coldRoute(30_000) }).toEqual(next)
    // Previous is a page of its own: it lands on the first page again.
    await page.getByTestId('audit-list-previous').click()
    await page.waitForURL(/\/org\/activity$/)
    await expect.poll(refs, { timeout: coldRoute(30_000) }).toEqual(first)
})

test('the endpoint refuses a cursor and a query it cannot read', async ({ page }) => {
    await signInAs(page, 'person-admin')
    await pickOrg(page, 'frontline')
    expect((await page.request.get('/api/audit?cursor=not-a-cursor')).status()).toBe(400)
    expect((await page.request.get('/api/audit?actor=erased%3Aabc')).status()).toBe(400)
})

// A test of its own: a signed-in session is sent on from the sign-in page, so a second person needs a clean one.
test('a member is refused the endpoint, and sent from the page back to the team', async ({ page }) => {
    await signInAs(page, 'person-member')
    expect((await page.request.get('/api/audit')).status()).toBe(403)
    await page.goto('/en/org/activity')
    await page.waitForURL('**/org')
})
