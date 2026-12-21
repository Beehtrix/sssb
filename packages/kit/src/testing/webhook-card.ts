/**
 * Driving SSSB's outbound webhook endpoints card (`WebhookEndpointsCard`, `@sssb/kit/components/webhook-endpoints-card`)
 * from a Playwright spec (safeinsights/sssb#1115). Shipped through `@sssb/kit/testing/e2e`, so it is SEAM-FREE and
 * imports nothing (scripts/build-testing-e2e.mjs refuses anything else): it reaches the page only through the methods
 * `WebhookCardPage` names, which Playwright's `Page` has.
 *
 * THE EVENT PICKER. The card's `webhook-event-kinds` test id lands on Mantine's hidden `role="combobox"` input, which
 * a non-searchable MultiSelect collapses under its pills box, so a plain click is taken by the box on top and the list
 * never opens. A forced click reaches the input and opens the list; each kind is then its `option` by name, and Escape
 * closes the list. Registering is disabled until a kind is chosen, so a click that registers also proves the choice.
 */

/* eslint-disable @typescript-eslint/no-explicit-any -- structural stand-ins for Playwright's types, which this file may not import */
/** The part of a Playwright `Locator` this file uses. */
export interface WebhookCardLocator {
    click(options?: { force?: boolean }): Promise<unknown>
    fill(value: string): Promise<unknown>
    textContent(): Promise<string | null>
    waitFor(options?: { state?: 'visible' | 'hidden' | 'attached' | 'detached'; timeout?: number }): Promise<unknown>
}

/** The part of a Playwright `Page` this file uses. */
export interface WebhookCardPage {
    getByTestId(testId: string): WebhookCardLocator
    getByRole(role: 'option', options: { name: string; exact?: boolean }): WebhookCardLocator
    keyboard: { press(key: string): Promise<any> }
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/** Chooses `kinds` in the card's event picker, each by its option's name, and closes the list. */
export async function pickWebhookEventKinds(page: WebhookCardPage, kinds: readonly string[]): Promise<void> {
    for (const kind of kinds) {
        // The list closes after each choice on some versions, so it is opened again for each kind.
        await page.getByTestId('webhook-event-kinds').click({ force: true })
        const option = page.getByRole('option', { name: kind, exact: true })
        await option.waitFor({ state: 'visible' })
        await option.click()
        await page.keyboard.press('Escape')
    }
}

/**
 * Registers an endpoint through the card: types `url`, picks `eventKinds`, presses Add, and answers the signing secret
 * the card shows once, after dismissing it. A step-up the server asks for (a recent second factor) is the spec's to
 * answer before this resolves; it waits for the secret as long as Playwright's own timeouts allow.
 */
export async function registerWebhookEndpoint(
    page: WebhookCardPage,
    input: { url: string; eventKinds: readonly string[] },
): Promise<string> {
    await page.getByTestId('webhook-url').fill(input.url)
    await pickWebhookEventKinds(page, input.eventKinds)
    await page.getByTestId('webhook-create').click()
    const secret = page.getByTestId('webhook-new-secret-value')
    await secret.waitFor({ state: 'visible' })
    const value = ((await secret.textContent()) ?? '').trim()
    await page.getByTestId('webhook-secret-dismiss').click()
    await secret.waitFor({ state: 'hidden' })
    return value
}
