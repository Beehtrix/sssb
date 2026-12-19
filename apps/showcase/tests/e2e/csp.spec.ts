import { expect, test, type Page } from '@playwright/test'
import { welcome } from '../catalog'
import { E2E_BUILD } from './support/budgets'

/**
 * The strict Content-Security-Policy this app sends (`src/csp.ts`, SSSB's recipe `docs/recipes/csp.md`,
 * safeinsights/sssb#453), proved where it matters: CI runs this spec against a PRODUCTION build (`E2E_BUILD=1`), where
 * Next puts the request's nonce on its own scripts and nothing allows `'unsafe-eval'`. Every other spec of the suite runs
 * under the same policy, so a page the policy broke fails there too; this one says why.
 */

const production = E2E_BUILD

/** Collects the page's policy violations from the start, through an init script, which the page's policy does not govern. */
async function watchViolations(page: Page): Promise<() => Promise<string[]>> {
    await page.addInitScript(() => {
        const seen: string[] = []
        ;(window as unknown as { __cspViolations: string[] }).__cspViolations = seen
        document.addEventListener('securitypolicyviolation', (event) => {
            seen.push(`${event.violatedDirective} ${event.blockedURI || '(inline)'}`)
        })
    })
    const refused: string[] = []
    page.on('console', (message) => {
        if (/Content Security Policy/i.test(message.text())) refused.push(message.text())
    })
    return async () => [
        ...(await page.evaluate(() => (window as unknown as { __cspViolations?: string[] }).__cspViolations ?? [])),
        ...refused,
    ]
}

/** The nonce a policy's `script-src` names. */
function nonceOf(policy: string): string {
    const found = /script-src [^;]*'nonce-([A-Za-z0-9+/_=-]+)'/.exec(policy)
    if (!found?.[1]) throw new Error(`no nonce in ${policy}`)
    return found[1]
}

test('a page carries a strict policy with a fresh nonce on every request, and the policy refuses nothing', async ({
    page,
}) => {
    const violations = await watchViolations(page)
    const first = await page.goto('/en')
    const policy = first?.headers()['content-security-policy'] ?? ''
    expect(policy).toContain("'strict-dynamic'")
    expect(policy).toContain("object-src 'none'")
    expect(policy).toContain("base-uri 'self'")
    // React's development build needs eval; a production build is never given it.
    expect(policy.includes("'unsafe-eval'")).toBe(!production)
    const nonce = nonceOf(policy)
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(welcome('en').title)

    // A second request gets another nonce.
    const second = await page.reload()
    expect(nonceOf(second?.headers()['content-security-policy'] ?? '')).not.toBe(nonce)

    expect(await violations()).toEqual([])
})

test('every script on the page carries the nonce', async ({ page }) => {
    // Under `next dev` the dev client inserts scripts of its own without the nonce (Turbopack's HMR client, which a nonced
    // script loads and `'strict-dynamic'` allows, and an empty inline script, which runs nothing and is never checked);
    // a production build has neither. The proof is the production build's, which CI runs (safeinsights/sssb#997); the
    // policy itself is checked under both, above.
    test.skip(!production, 'next dev adds scripts without the nonce; this proof runs against the production build')
    const response = await page.goto('/en')
    const nonce = nonceOf(response?.headers()['content-security-policy'] ?? '')

    // Every script on the hydrated page, Next's own and the color-scheme script included, and any the client runtime
    // inserted, carries the nonce. The browser hides the attribute once the policy has read it, so the property is what
    // tells.
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(welcome('en').title)
    const scripts = await page.evaluate(() =>
        [...document.querySelectorAll('script')].map((script) => ({
            nonce: script.nonce,
            src: script.src,
            inline: script.src === '' ? script.textContent?.slice(0, 40) : undefined,
        })),
    )
    expect(scripts.length).toBeGreaterThan(0)
    expect(scripts.filter((script) => script.nonce !== nonce)).toEqual([])
})

test('the page hydrates under the policy: a form round-trips through React', async ({ page }) => {
    const violations = await watchViolations(page)
    const copy = welcome('en')
    await page.goto('/en')
    await page.getByLabel(copy.nameLabel).fill('ada lovelace')
    await page.getByRole('button', { name: copy.greetButton }).click()
    await expect(page.getByTestId('greeting')).toHaveText(copy.greeting.replace('{name}', 'Ada Lovelace'))
    expect(await violations()).toEqual([])
})

test('an API route is sent no page policy', async ({ request }) => {
    const response = await request.get('/api/health')
    expect(response.headers()['content-security-policy']).toBeUndefined()
})
