import { expect, test, type Page } from '@playwright/test'
import { clickUserMenuItem } from '../page-frame'
import { seedPeople } from '../people'

/**
 * The claim this app exists to prove: an item written in one tenant is invisible from the other, through the
 * entire stack (UI → route → withTenant → RLS on pglite).
 *
 * Crossing tenants is done the way a real user would, not through the Simulator panel: sign out, sign in
 * as somebody whose home tenant differs.
 */

async function signInAs(page: Page, personId: string) {
    await page.goto('/en/signin')
    await page.getByTestId(`person-${personId}`).click()
    await page.waitForURL('**/dashboard')
}

async function signOut(page: Page) {
    await clickUserMenuItem(page, 'menu-signout')
    await page.waitForURL(/\/en\/?$/)
}

/** Hydration-safe entry: right after a navigation, filling the controlled input can beat React
 *  hydration, so the DOM has the text but state does not and the button stays disabled. */
async function addItem(page: Page, title: string) {
    await expect(async () => {
        await page.getByTestId('item-input').fill(title)
        await expect(page.getByTestId('item-add')).toBeEnabled({ timeout: 1_000 })
    }).toPass()
    await page.getByTestId('item-add').click()
    await expect(page.getByTestId('items-list')).toContainText(title)
}

test('an item created in one tenant is invisible from the other', async ({ page }) => {
    const secret = `first-tenant-item-${Date.now()}`

    // The team admin's tenant.
    await signInAs(page, seedPeople.teamAdmin.id)
    await expect(page.getByTestId('active-tenant')).toHaveText(seedPeople.teamAdmin.tenantName)
    await addItem(page, secret)

    // Reload proves the row survived a round trip through Postgres rather than living in React state.
    await page.reload()
    await expect(page.getByTestId('items-list')).toContainText(secret)

    // Cross to the other tenant: the other tenant's admin must not see it, and their own view starts empty.
    await signOut(page)
    await signInAs(page, seedPeople.otherTenantAdmin.id)
    await expect(page.getByTestId('active-tenant')).toHaveText(seedPeople.otherTenantAdmin.tenantName)
    await expect(page.getByTestId('items-card')).toBeVisible()
    await expect(page.getByTestId('items-card')).not.toContainText(secret)

    // ...and back again: the first item is still there.
    await signOut(page)
    await signInAs(page, seedPeople.teamAdmin.id)
    await expect(page.getByTestId('items-list')).toContainText(secret)
})

/** A fresh item's title, and the rows that show it: an item added once must show once. */
function freshItem(page: Page, name: string) {
    const title = `${name}-${Date.now()}`
    return { title, rows: page.getByTestId('item-row').filter({ hasText: title }) }
}

/** Waits until the card has settled the add: it clears its draft once `onAdd` has resolved. */
async function addSettled(page: Page) {
    await expect(page.getByTestId('item-input')).toHaveValue('')
}

/**
 * True for a request for the list's first page (no cursor), the one the dashboard makes as it loads. Under `next dev`
 * the dashboard asks for it more than once (React's development checks run its effect twice, and the page can mount
 * again), so each spec below holds every such request, not just the first.
 */
const isFirstPage = (url: string, method: string) => method === 'GET' && new URL(url).search === ''

test('an item added while the first page loads shows once, when that page read it and lands first', async ({
    page,
}) => {
    const { title, rows } = freshItem(page, 'read-after-insert')
    await signInAs(page, seedPeople.teamAdmin.id)
    // The reload's first page is held until the add has written its row, so it reads the row; the add's answer is
    // held until that page is on screen, so the glue is handed a row it already shows.
    let inserted!: () => void
    const insertDone = new Promise<void>((resolve) => (inserted = resolve))
    let asked = 0
    let landed = 0
    let askedBeforeInsert = -1
    await page.route('**/api/items', async (route) => {
        const request = route.request()
        if (isFirstPage(request.url(), request.method())) {
            asked += 1
            await insertDone
            await route.fulfill({ response: await route.fetch() })
            landed += 1
            return
        }
        askedBeforeInsert = asked
        const answer = await route.fetch()
        inserted()
        await expect.poll(() => landed).toBe(asked)
        await rows.first().waitFor()
        await route.fulfill({ response: answer })
    })

    await page.reload()
    await addItem(page, title)
    await addSettled(page)
    await expect(rows).toHaveCount(1)
    // A first page asked for after the insert was let through would land on its own and could hide a duplicate.
    expect(asked).toBe(askedBeforeInsert)
})

test('an item added while the first page loads stays, when that page read before it and lands last', async ({
    page,
}) => {
    const { title, rows } = freshItem(page, 'read-before-insert')
    await signInAs(page, seedPeople.teamAdmin.id)
    // A row the first page is sure to hold, so the test can tell when that page has landed. Written outside the page,
    // which `page.route` does not see.
    const landmark = freshItem(page, 'landmark')
    expect((await page.request.post('/api/items', { data: { title: landmark.title } })).ok()).toBe(true)
    // The reload's first page is read at once and its answer held; the add is written after that read, so the page
    // lacks the row, and it lands only once the glue has shown the row.
    let release!: () => void
    const added = new Promise<void>((resolve) => (release = resolve))
    let asked = 0
    let read = 0
    let landed = 0
    let askedBeforeInsert = -1
    await page.route('**/api/items', async (route) => {
        const request = route.request()
        if (isFirstPage(request.url(), request.method())) {
            asked += 1
            const answer = await route.fetch()
            read += 1
            await added
            await route.fulfill({ response: answer })
            landed += 1
            return
        }
        await expect.poll(() => asked > 0 && read === asked).toBe(true)
        askedBeforeInsert = asked
        await route.continue()
    })

    await page.reload()
    await addItem(page, title)
    await addSettled(page)
    release()
    // Every held page has landed, and the list shows one of them (its landmark row).
    await expect.poll(() => landed).toBe(asked)
    await expect(landmark.rows).toHaveCount(1)
    await expect(rows).toHaveCount(1)
    // A first page asked for after the insert would hold the row, and landing last could put it back.
    expect(asked).toBe(askedBeforeInsert)
})

test('the items list pages, and the endpoint refuses a cursor it cannot read', async ({ page }) => {
    await signInAs(page, seedPeople.teamAdmin.id)
    await expect(page.getByTestId('items-card')).toBeVisible()

    // The default page is 20, so 22 more items guarantee the list is longer than one page whatever else this
    // run has already written. Written through the route, the way the card's own add button does.
    const stamp = Date.now()
    for (let index = 0; index < 22; index++) {
        const response = await page.request.post('/api/items', { data: { title: `paged-${stamp}-${index}` } })
        expect(response.ok()).toBe(true)
    }
    await page.reload()
    const rows = page.getByTestId('item-row')
    await expect(rows).toHaveCount(20)
    await expect(page.getByTestId('items-load-more')).toBeVisible()

    // "Show older items" APPENDS: what is on screen stays, in the same order, and the button goes away at the
    // end of the list. Walked with a guard rather than one click, because this world keeps its rows between
    // runs and the list can be longer than two pages.
    let previous = await rows.allTextContents()
    for (let click = 0; click < 20; click++) {
        if (!(await page.getByTestId('items-load-more').isVisible())) break
        await page.getByTestId('items-load-more').click()
        await expect(rows).not.toHaveCount(previous.length)
        const current = await rows.allTextContents()
        expect(current.slice(0, previous.length)).toEqual(previous)
        previous = current
    }
    await expect(page.getByTestId('items-load-more')).toHaveCount(0)
    expect(previous.length).toBeGreaterThan(20)
    expect(new Set(previous).size).toBe(previous.length)

    // A malformed cursor is a 400, never a silent first page; the server also caps the page size itself.
    const bad = await page.request.get('/api/items?cursor=not-a-cursor')
    expect(bad.status()).toBe(400)
    expect(await bad.json()).toEqual({ error: 'invalid-cursor' })
    const single = await page.request.get('/api/items?limit=1')
    const onePage = (await single.json()) as { items: unknown[]; nextCursor: string | null }
    expect(onePage.items.length).toBe(1)
    expect(onePage.nextCursor).not.toBeNull()
    const greedy = await page.request.get('/api/items?limit=1000000')
    expect(greedy.status()).toBe(200)
    expect(((await greedy.json()) as { items: unknown[] }).items.length).toBeLessThanOrEqual(100)
})
