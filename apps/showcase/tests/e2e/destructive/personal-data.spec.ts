import { inflateRawSync } from 'node:zlib'
import { expect, test, type Page } from '@playwright/test'
import { pickOrg } from '../support/org-switcher'
import { signInAs } from '../support/people'

/**
 * A person's data (safeinsights/sssb#101, ADR-0016): a copy of it, and erasure, end to end through the routes and the
 * kit's screens, in the simulated world. DESTRUCTIVE: an erasure tombstones a seed person and a restore rewrites the
 * world, so this lives in the post-chromium destructive project and resets the world at the start of each test and after
 * the last (as the access-gates spec does).
 *
 * The cast, from the seed: Marisol (`person-member`) is a member of the frontline desk; Dana (`person-admin`) is its
 * admin; Olive (`person-operator`) acts in the operators' org. The showcase's policy: a person's erasure waits for an
 * operator's approval, is then held for 7 days, and the person's team admins are told while it is held.
 *
 * Scheduled work only runs when something ticks it. Here the Simulator does: moving its clock past a hold runs what is
 * due, the erasure and the replay after a restore included, as the scheduled tick does.
 */

const DAY_MS = 86_400_000
const HOUR_MS = 3_600_000
const MARISOL = 'marisol.vega@example.test'

test.describe.configure({ mode: 'serial' })

async function reset(page: Page) {
    const response = await page.request.post('/api/simulator/reset', { data: {} })
    expect(response.ok()).toBeTruthy()
}

/**
 * Signs in as another person. The sign-in page sends a signed-in person on to the dashboard, so the picker is only there
 * for a signed-out browser: drop the session first.
 */
async function asPerson(page: Page, personId: string) {
    await page.context().clearCookies()
    await signInAs(page, personId)
}

test.beforeEach(async ({ page }) => {
    await signInAs(page, 'person-admin')
    await reset(page)
})

test.afterAll(async ({ browser, baseURL }) => {
    const context = await browser.newContext({ baseURL })
    try {
        await context.request.post('/api/simulator/reset', { data: {} })
        // A reset keeps saved snapshots, and a world keeps only twenty: a local run shares the developer's world.
        await context.request.post('/api/simulator/snapshots/delete', { data: { name: 'before-erasure' } })
    } finally {
        await context.close()
    }
})

/** Moves the world's clock, which runs everything that is then due: the personal-data drain and the replay too. */
async function advance(page: Page, deltaMs: number) {
    const response = await page.request.post('/api/simulator/clock', { data: { action: 'advance', deltaMs } })
    expect(response.ok()).toBeTruthy()
    ranDue.push(await response.json())
}

/** What each advance ran, for the message of an erasure that did not happen. */
const ranDue: unknown[] = []

/**
 * Expects Marisol erased: in no team of the world's people. The showcase keeps the identity provider's account (the
 * default, `accountErasure: 'keep'`), so she is still listed, with no team left. When she has one, says where her
 * erasure stands (the operators' list, when the caller may read it) and what the clock's advances ran: a request blocked
 * on a step shows its error.
 */
async function expectMarisolErased(page: Page) {
    if ((await marisolTeams(page)).length === 0) return
    const open = await page.request.get('/api/personal-data/requests')
    throw new Error(
        `Marisol is still in a team. Open requests: ${open.ok() ? JSON.stringify(await open.json()) : open.status()}; ` +
            `what the advances ran: ${JSON.stringify(ranDue)}`,
    )
}

/** Runs what is due now, without moving the clock. */
async function runDue(page: Page): Promise<{ erasureReplay: { reopened: number } | null }> {
    const response = await page.request.post('/api/simulator/schedules/run-due', { data: {} })
    expect(response.ok()).toBeTruthy()
    return (await response.json()) as { erasureReplay: { reopened: number } | null }
}

/** The teams the world's people list gives Marisol: none once she is erased (her account is kept, her teams are not). */
async function marisolTeams(page: Page): Promise<string[]> {
    const response = await page.request.get('/api/simulator/summary')
    expect(response.ok()).toBeTruthy()
    const people = ((await response.json()) as { people: { key: string; orgs: { orgSlug: string }[] }[] }).people
    return people.find((person) => person.key === 'person:person-member')?.orgs.map((org) => org.orgSlug) ?? []
}

/** Types the person's address and submits the erase form on their profile (hydration-safe, as the other specs). */
async function askToBeErased(page: Page, email: string) {
    await page.goto('/en/profile')
    await page.getByTestId('your-data-erase-open').click()
    await expect(async () => {
        await page.getByTestId('your-data-erase-confirm-input').fill(email)
        await expect(page.getByTestId('your-data-erase-submit')).toBeEnabled({ timeout: 1_000 })
    }).toPass()
    await page.getByTestId('your-data-erase-submit').click()
}

/**
 * One file of a zip, read with Node's own inflate: the archive's local headers carry each entry's method, sizes and name
 * (the copy is written whole, with no data descriptors), so the entry's bytes follow its header. Null when it is not
 * there.
 */
function zipEntry(zip: Buffer, name: string): string | null {
    let at = 0
    while (at + 30 <= zip.length && zip.readUInt32LE(at) === 0x04034b50) {
        const method = zip.readUInt16LE(at + 8)
        const size = zip.readUInt32LE(at + 18)
        const nameLength = zip.readUInt16LE(at + 26)
        const extraLength = zip.readUInt16LE(at + 28)
        const entryName = zip.toString('utf8', at + 30, at + 30 + nameLength)
        const start = at + 30 + nameLength + extraLength
        const data = zip.subarray(start, start + size)
        if (entryName === name) return (method === 8 ? inflateRawSync(data) : data).toString('utf8')
        at = start + size
    }
    return null
}

const requestRow = (page: Page, state: string) =>
    page.locator(`[data-testid="personal-data-request-row"][data-state="${state}"]`)

test('a person asks for a copy and downloads it; an operator is refused it', async ({ page }) => {
    await asPerson(page, 'person-member')
    await page.goto('/en/profile')
    await expect(async () => {
        await page.getByTestId('your-data-export-request').click({ timeout: 2_000 })
        await expect(page.getByTestId('your-data-export-status')).toBeVisible({ timeout: 2_000 })
    }).toPass()

    // The scheduled tick makes the copy; here the Simulator runs what is due.
    await runDue(page)
    await page.reload()
    await expect(page.getByTestId('your-data-export-download')).toBeVisible()

    const view = (await (await page.request.get('/api/personal-data')).json()) as { export: { requestId: string } }
    const url = `/api/personal-data/export/${view.export.requestId}/download`
    const download = await page.request.get(url, { maxRedirects: 0 })
    expect(download.status()).toBe(303)
    expect(download.headers()['location']).toBeTruthy()

    // The copy holds what the people directory recorded of her when she signed in (safeinsights/sssb#474): her name and
    // verified address, filed under her team.
    const zip = await page.request.get(download.headers()['location']!)
    expect(zip.ok()).toBeTruthy()
    const directory = zipEntry(Buffer.from(await zip.body()), 'sections/peopleDirectory.json')
    expect(directory).not.toBeNull()
    const section = JSON.parse(directory!) as { teams: { rows: { name: string | null; email: string | null }[] }[] }
    expect(section.teams.flatMap((team) => team.rows)).toContainEqual(
        expect.objectContaining({ name: 'Marisol Vega', email: MARISOL }),
    )

    // An operator may ask for someone's copy, never download it: the same 404 a missing copy gets.
    await asPerson(page, 'person-operator')
    const refused = await page.request.get(url, { maxRedirects: 0 })
    const missing = await page.request.get('/api/personal-data/export/00000000-0000-4000-8000-000000000000/download', {
        maxRedirects: 0,
    })
    expect(refused.status()).toBe(404)
    expect({ status: refused.status(), body: await refused.text() }).toEqual({
        status: missing.status(),
        body: await missing.text(),
    })
})

test('an erasure is asked for, approved, paused by the team admin, resumed by an operator, then run after its hold', async ({
    page,
}) => {
    // The person asks; the app's policy has an operator approve it first.
    await asPerson(page, 'person-member')
    await askToBeErased(page, MARISOL)
    await expect(page.getByTestId('your-data-erase-status')).toHaveAttribute('data-state', 'requested')

    // The operator approves it: held for the app's days.
    await asPerson(page, 'person-operator')
    await page.goto('/en/personal-data')
    await expect(requestRow(page, 'requested')).toHaveCount(1)
    await requestRow(page, 'requested').getByTestId('personal-data-approve').click()
    await expect(requestRow(page, 'held')).toHaveCount(1)

    // Their team's admin is told, follows the notice to its page, and pauses it.
    await asPerson(page, 'person-admin')
    // Opened hydration-safe: a click on the bell before React hydrates the header is swallowed with no error.
    await expect(async () => {
        if (!(await page.getByTestId('notification-link').first().isVisible())) {
            await page.getByTestId('notification-bell').click({ timeout: 2_000 })
        }
        await expect(page.getByTestId('notification-link').first()).toBeVisible({ timeout: 2_000 })
    }).toPass()
    await page.getByTestId('notification-link').first().click()
    await page.waitForURL('**/personal-data/requests/**')
    await page.getByTestId('held-notice-reason').click()
    await page.getByRole('option', { name: 'Handing over their work' }).click()
    await page.getByTestId('held-notice-pause').click()
    await expect(page.getByTestId('held-notice-paused')).toBeVisible()

    // A paused erasure does not run, however long it waits; the operator resumes it.
    await advance(page, 8 * DAY_MS)
    await asPerson(page, 'person-operator')
    await page.goto('/en/personal-data')
    await expect(requestRow(page, 'paused')).toHaveCount(1)
    await requestRow(page, 'paused').getByTestId('personal-data-resume').click()
    await expect(requestRow(page, 'held')).toHaveCount(1)

    // After the hold, the first pass erases; the settle pass 15 minutes later finishes it.
    await advance(page, HOUR_MS)
    await advance(page, HOUR_MS)
    await expectMarisolErased(page)

    // Gone from the team's member list; the agreement they accepted is kept, under a pseudonym the operators find again
    // by the address the person gives.
    await asPerson(page, 'person-admin')
    await page.goto('/en/org')
    await pickOrg(page, 'frontline')
    await expect(page.getByTestId(`member-${MARISOL}`)).toHaveCount(0)
    const found = await page.request.post('/api/personal-data/acceptances', { data: { email: MARISOL } })
    // Dana is a team admin, not an operator: she may not read the log.
    expect(found.status()).toBe(403)
    await asPerson(page, 'person-operator')
    const hits = (await (
        await page.request.post('/api/personal-data/acceptances', { data: { email: MARISOL } })
    ).json()) as { hits: { pseudonym: string; acceptances: unknown[] }[] }
    expect(hits.hits).toHaveLength(1)
    expect(hits.hits[0]!.pseudonym).toMatch(/^erased:/)
    expect(hits.hits[0]!.acceptances.length).toBeGreaterThan(0)

    // The erasure is finished: nothing is left open for the operators.
    await page.goto('/en/personal-data')
    await expect(page.getByTestId('personal-data-requests-empty')).toBeVisible()
})

test('snapshots: save, erase, restore, and the tick replays the erasure', async ({ page }) => {
    await asPerson(page, 'person-operator')
    const saved = await page.request.post('/api/simulator/snapshots', { data: { name: 'before-erasure' } })
    expect(saved.ok()).toBeTruthy()

    // An operator starts the erasure; after the hold it runs, and the person is in no team.
    const started = await page.request.post('/api/personal-data/people/erase', { data: { userId: 'person-member' } })
    expect(started.ok()).toBeTruthy()
    await advance(page, 8 * DAY_MS)
    await advance(page, HOUR_MS)
    await expectMarisolErased(page)

    // The world is restored to before the erasure: her rows are back, as a database restored from a backup brings them
    // back. The erasure log is storage, and the identity provider is no part of a database's backup, so a restore
    // touches neither: her teams stay gone (safeinsights/sssb#398).
    const restored = await page.request.post('/api/simulator/snapshots/restore', { data: { name: 'before-erasure' } })
    expect(restored.ok()).toBeTruthy()
    expect(await marisolTeams(page)).toEqual([])

    // The next tick replays the log: the replay reopens the erasure, and the ticks after it (the drain runs before the
    // replay in one tick) run it, then its settle pass finishes it. It does not take the provider's half again, which
    // the restore left as it was.
    const replayed = await runDue(page)
    expect(replayed.erasureReplay?.reopened).toBe(1)
    await advance(page, HOUR_MS)
    await advance(page, HOUR_MS)
    const open = (await (await page.request.get('/api/personal-data/requests')).json()) as { requests: unknown[] }
    expect(open.requests).toHaveLength(0)
    await expectMarisolErased(page)
})

// safeinsights/sssb#396: the provider keeps the account (the default), so a second erasure of a person already erased
// opens a new request, with a hold and its notices, where it should open nothing. Skipped until that is settled; what it
// pins is the answer, whichever way it goes: nothing is left open for the operators.
test.fixme('a second erasure of an erased person opens nothing (safeinsights/sssb#396)', async ({ page }) => {
    await asPerson(page, 'person-operator')
    const started = await page.request.post('/api/personal-data/people/erase', { data: { userId: 'person-member' } })
    expect(started.ok()).toBeTruthy()
    await advance(page, 8 * DAY_MS)
    await advance(page, HOUR_MS)
    await expectMarisolErased(page)

    await page.request.post('/api/personal-data/people/erase', { data: { userId: 'person-member' } })
    const open = (await (await page.request.get('/api/personal-data/requests')).json()) as { requests: unknown[] }
    expect(open.requests).toHaveLength(0)
})
