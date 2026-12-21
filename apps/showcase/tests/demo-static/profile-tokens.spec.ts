import path from 'node:path'
import { expect, test } from '@playwright/test'
import { clickUserMenuItem } from '../page-frame'

/**
 * The profile's "Personal API tokens" section in the static demo (safeinsights/sssb#986): over the demo world's twin of
 * the token store, a person makes a token, is shown its fake text once, sees it listed, and revokes it. The demo has no
 * server, so the text opens nothing.
 */
const indexUrl = `file://${path.resolve(__dirname, '../../dist-demo/index.html')}`

test('a person mints a personal API token on the profile, sees it once, and revokes it', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.goto(indexUrl)
    await page.getByTestId('dashboard-link').click()
    await page.getByTestId('person-person-admin').click()
    await expect(page.getByTestId('signed-in-as')).toBeVisible()
    await clickUserMenuItem(page, 'menu-profile')

    const section = page.getByTestId('personal-tokens')
    await expect(section).toBeVisible()
    await expect(page.getByTestId('personal-tokens-empty')).toBeVisible()

    await page.getByTestId('personal-tokens-form').getByRole('textbox').fill('my laptop')
    await page.getByTestId('personal-tokens-create').click()
    await expect(page.getByTestId('personal-tokens-secret-text')).toHaveText('demo-token-1-not-real')
    await expect(section.getByTestId('personal-tokens-row')).toHaveCount(1)
    await expect(section.getByTestId('personal-tokens-row')).toContainText('my laptop')

    await page.getByTestId('personal-tokens-done').click()
    await expect(page.getByTestId('personal-tokens-secret')).toHaveCount(0)

    await page.getByTestId('personal-tokens-revoke').click()
    await page.getByTestId('personal-tokens-revoke-yes').click()
    await expect(section.getByTestId('personal-tokens-row')).toHaveAttribute('data-state', 'revoked')
})

test("past the deployment's cap, a mint revokes the least recently used token to make room", async ({ page }) => {
    // The showcase declares three live tokens a person in a team, the least recently used revoked past them
    // (config/personal-tokens.ts); the demo's twin applies it as the server's mint does (safeinsights/sssb#1075).
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.goto(indexUrl)
    await page.getByTestId('dashboard-link').click()
    await page.getByTestId('person-person-admin').click()
    await expect(page.getByTestId('signed-in-as')).toBeVisible()
    await clickUserMenuItem(page, 'menu-profile')

    const section = page.getByTestId('personal-tokens')
    const rows = section.getByTestId('personal-tokens-row')
    for (const label of ['first', 'second', 'third', 'fourth']) {
        await page.getByTestId('personal-tokens-form').getByRole('textbox').fill(label)
        await page.getByTestId('personal-tokens-create').click()
        await expect(page.getByTestId('personal-tokens-secret-text')).toBeVisible()
        await page.getByTestId('personal-tokens-done').click()
    }
    await expect(rows).toHaveCount(4)
    await expect(rows.and(page.locator('[data-state="active"]'))).toHaveCount(3)
    await expect(rows.and(page.locator('[data-state="revoked"]'))).toHaveCount(1)
    await expect(rows.and(page.locator('[data-state="revoked"]'))).toContainText('first')
})
