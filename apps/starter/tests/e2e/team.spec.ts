import { rmSync } from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { seedPeople } from '../people'

/**
 * The team page's invitation, end to end: an admin invites an address, the invitation's mail link (read in the
 * Simulator's Mail tab) opens the accept page, the invitee gives a name, and lands in the team as its member. It
 * creates a person and consumes an invitation, which outlive the page, so it removes the simulated identity provider's
 * people and team overlays when it ends.
 */
const authDir = path.join(__dirname, '..', '..', '.data', 'auth')
test.afterAll(() => {
    for (const file of ['people.json', 'team.json']) rmSync(path.join(authDir, file), { force: true })
})

/** A wait that only `next dev`'s compile makes long: `ms` there, the config's budget on a production build. */
const onDev = (ms: number): number => (process.env['E2E_BUILD'] === '1' ? 10_000 : ms)

/** The pill renders before React attaches its click handler; the panel stamps `data-hydrated` once it has. */
async function openPanel(page: Page) {
    const panel = page.getByTestId('simulator-panel')
    await expect(async () => {
        if (await panel.isVisible()) return
        await page.locator('[data-testid="simulator-pill"][data-hydrated]').click({ timeout: 2_000 })
        await expect(panel).toBeVisible({ timeout: 2_000 })
    }).toPass({ timeout: onDev(30_000) })
}

test('an invitation sent from the team page is accepted from its mail link, into the team', async ({ page }) => {
    const invitee = `joiner-${Date.now()}@example.test`
    await page.context().clearCookies()
    await page.goto('/en/signin')
    await page.getByTestId(`person-${seedPeople.teamAdmin.id}`).click()
    await page.waitForURL('**/en/dashboard')

    await page.goto('/en/org')
    await page.getByTestId('invite-email').fill(invitee)
    await page.getByTestId('invite-submit').click()
    await expect(page.getByTestId(`invite-${invitee}`)).toBeVisible()

    // The invitation's mail, in every inbox's view, and its link: the accept page this app serves.
    await openPanel(page)
    await page.getByTestId('simulator-tab-mail').click()
    await page.getByTestId('mail-scope-all').click()
    await page.getByTestId('simulator-mail').getByText(invitee).first().click()
    const link = page.getByTestId('mail-link').first()
    await expect(link).toBeVisible()
    await link.click()
    await page.waitForURL('**/en/accept-invite?**')

    await page.getByTestId('accept-name').fill('Jo Joiner')
    await page.getByTestId('accept-submit').click()
    await page.waitForURL('**/en/dashboard')
    // Accepting signed the invitee in: the dashboard is theirs, not the inviter's.
    await expect(page.getByTestId('signed-in-as')).toContainText('Jo Joiner')

    // The invitee is now a member of the team: the team page lists them, and no longer as an invitation.
    await page.goto('/en/org')
    await expect(page.getByTestId(`member-${invitee}`)).toContainText('Jo Joiner')
    await expect(page.getByTestId(`invite-${invitee}`)).toHaveCount(0)
})
