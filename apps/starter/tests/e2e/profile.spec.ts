import { expect, test, type Page } from '@playwright/test'
import { ports } from '../../config/ports'
import { seedPeople } from '../people'

/**
 * The page every app that keeps personal data owes: a person asks for a copy of their data and downloads it (where the
 * app keeps storage: with `ports.storage` `none`, `config/ports.ts`, no copy is offered, as the deployment makes none),
 * and asks to be erased and changes their mind. The other tenant's admin is the person, and nobody is erased: the
 * erasure is cancelled during its hold, so the world is left as it was found and no other spec's data is touched.
 *
 * Scheduled work only runs when something ticks it; here the Simulator's run-due does.
 */

async function signInAs(page: Page, personId: string) {
    await page.goto('/en/signin')
    await page.getByTestId(`person-${personId}`).click()
    await page.waitForURL('**/dashboard')
}

test('a person is offered no copy of their data where the app keeps no storage', async ({ page }) => {
    test.skip(ports.storage !== 'none', 'the app keeps storage: the next test downloads the copy')
    await signInAs(page, seedPeople.otherTenantAdmin.id)
    await page.goto('/en/profile')
    await expect(page.getByTestId('your-data')).toBeVisible()
    // Loaded: the erasure is offered (or one an earlier run left is open), and the copy is not.
    await expect(page.getByTestId('your-data-erase-open').or(page.getByTestId('your-data-erase-cancel'))).toBeVisible()
    await expect(page.getByTestId('your-data-export-request')).toHaveCount(0)
    // Asking anyway is answered as the deployment answers it: the feature is unavailable, never the person's fault.
    const asked = await page.request.post('/api/personal-data/export', { data: {} })
    expect(asked.status()).toBe(501)
    expect(await asked.json()).toEqual({ error: 'export-unavailable' })
})

test('a person asks for a copy of their data and downloads it', async ({ page }) => {
    test.skip(ports.storage === 'none', 'the app keeps no storage, so no copy is made: the test before says so')
    await signInAs(page, seedPeople.otherTenantAdmin.id)
    await page.goto('/en/profile')
    await expect(page.getByTestId('your-data')).toBeVisible()

    // A copy left over from an earlier run on this world may be downloadable, or still being made: ask only when there
    // is none, then let the Simulator run what is due (a no-op when nothing is).
    const request = page.getByTestId('your-data-export-request')
    if (await request.isVisible()) {
        await expect(async () => {
            await request.click({ timeout: 2_000 })
            await expect(page.getByTestId('your-data-export-status')).toBeVisible({ timeout: 2_000 })
        }).toPass()
    }
    const due = await page.request.post('/api/simulator/schedules/run-due', { data: {} })
    expect(due.ok()).toBeTruthy()
    await page.reload()
    await expect(page.getByTestId('your-data-export-download')).toBeVisible()

    const view = (await (await page.request.get('/api/personal-data')).json()) as { export: { requestId: string } }
    const download = await page.request.get(`/api/personal-data/export/${view.export.requestId}/download`, {
        maxRedirects: 0,
    })
    expect(download.status()).toBe(303)
    expect(download.headers()['location']).toBeTruthy()

    // SSSB told them the copy was ready, in the page frame's bell, with a link to the profile they download it from.
    await page.getByTestId('notification-bell').click()
    await expect(page.locator('[data-testid="notification-link"][href="/en/profile"]').first()).toBeVisible()
})

test('a person asks to be erased, sees when, and cancels it during the hold', async ({ page }) => {
    await signInAs(page, seedPeople.otherTenantAdmin.id)
    await page.goto('/en/profile')
    // An erasure a failed earlier run left held on this world is cancelled first (once the section has loaded).
    await expect(page.getByTestId('your-data')).toBeVisible()
    const leftover = page.getByTestId('your-data-erase-cancel')
    if (await leftover.isVisible()) await leftover.click()
    await page.getByTestId('your-data-erase-open').click()

    // The submit stays disabled until the address is typed in full.
    await page.getByTestId('your-data-erase-confirm-input').fill('someone.else@example.test')
    await expect(page.getByTestId('your-data-erase-submit')).toBeDisabled()
    await expect(async () => {
        await page.getByTestId('your-data-erase-confirm-input').fill(seedPeople.otherTenantAdmin.email)
        await expect(page.getByTestId('your-data-erase-submit')).toBeEnabled({ timeout: 1_000 })
    }).toPass()
    await page.getByTestId('your-data-erase-submit').click()

    // This app's policy holds it for days: the person is told when, and may cancel.
    await expect(page.getByTestId('your-data-erase-status')).toHaveAttribute('data-state', 'held')
    await page.getByTestId('your-data-erase-cancel').click()
    await expect(page.getByTestId('your-data-erase-open')).toBeVisible()
})
