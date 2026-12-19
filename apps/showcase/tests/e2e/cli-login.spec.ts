import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'
import { startLoopbackLogin } from '../../scripts/cli-login'
import { signInAs } from './support/people'

/**
 * The command-line login's whole loop (safeinsights/sssb#108, phase 2), as an app's CLI runs it: the reference client
 * (`scripts/cli-login.ts`) listens on a loopback port in this test's process, the browser approves on the app's page,
 * the app redirects to the loopback with a one-time code, and the client trades it for a token that then reads the
 * ticket queue.
 */

function originOf(baseURL: string | undefined): string {
    if (!baseURL) throw new Error('the Playwright config gives no baseURL')
    return new URL(baseURL).origin
}

test('a signed-in person approves, and the CLI gets a token that works', async ({ page, request, baseURL }) => {
    await signInAs(page, 'person-admin')
    const login = await startLoopbackLogin({ origin: originOf(baseURL), label: 'e2e laptop', timeoutMs: 60_000 })
    try {
        await page.goto(login.approvalUrl)
        await expect(page.getByTestId('cli-login-approval')).toBeVisible()
        await expect(page.getByTestId('cli-login-label')).toHaveValue('e2e laptop')
        await page.waitForLoadState('networkidle')
        const results = await new AxeBuilder({ page }).analyze()
        expect(results.violations).toEqual([])

        await page.getByTestId('cli-login-approve').click()
        const token = await login.token
        expect(token).toMatch(/^sssb_pat_[0-9a-f]{32}_[0-9a-f]{64}$/)
        const tickets = await request.get('/api/tickets', { headers: { 'x-sssb-token': token } })
        expect(tickets.status()).toBe(200)
    } finally {
        login.close()
    }
})

test('a signed-out person signs in first and comes back to the same request', async ({ page, baseURL }) => {
    const login = await startLoopbackLogin({ origin: originOf(baseURL), label: 'after sign-in', timeoutMs: 60_000 })
    try {
        await page.goto(login.approvalUrl)
        await page.waitForURL('**/signin?**')
        await page.getByTestId('person-person-admin').click()
        await page.waitForURL('**/cli-login?**')
        await expect(page.getByTestId('cli-login-label')).toHaveValue('after sign-in')
    } finally {
        login.close()
    }
})

test('denying tells the CLI, and nothing is issued', async ({ page, baseURL }) => {
    await signInAs(page, 'person-admin')
    const login = await startLoopbackLogin({ origin: originOf(baseURL), timeoutMs: 60_000 })
    try {
        await page.goto(login.approvalUrl)
        await page.getByTestId('cli-login-deny').click()
        await expect(login.token).rejects.toThrow(/access_denied/)
    } finally {
        login.close()
    }
})

test('a link whose redirect is not a loopback one offers nothing to approve', async ({ page }) => {
    await signInAs(page, 'person-admin')
    await page.goto(
        '/en/cli-login?redirect_uri=https%3A%2F%2Fevil.test%2Fcb&code_challenge=' +
            'A'.repeat(43) +
            '&code_challenge_method=S256&state=s',
    )
    await expect(page.getByTestId('cli-login-invalid')).toBeVisible()
    await expect(page.getByTestId('cli-login-approve')).toHaveCount(0)
})
