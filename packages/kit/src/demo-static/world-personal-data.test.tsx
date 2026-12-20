import { loadAppMessages } from '@sssb/app-config/messages'
import { strFromU8, unzipSync } from 'fflate'
import { NextIntlClientProvider } from 'next-intl'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import enFramework from '../i18n/messages/en.json'
import { mergeMessages } from '../i18n/messages'
import { DisplayTimeZoneProvider } from '../components/time-zone'
import { totpCode } from '../core/totp'
import { useDemoWorld } from './world'
import type { DemoWorldOptions } from './contracts'

/**
 * The static demo's personal-data twin against its world: the erasure's states and who may move them, the run on the
 * world clock, and a person's copy. The fixture seeds no agreement, so this file gives it one that everyone in `harbor`
 * has accepted (the evidence an erasure keeps). The policy is the fixture's (a person's request waits for an operator,
 * 3 days, team admins and operators told, copies on) unless a test says otherwise.
 *
 * Ada (`fixture-lead`) and Bo (`fixture-hand`) manage `depot`; Cy (`fixture-crew`) is a member of it; Di
 * (`fixture-steward`) is an operator, acting in the operator org.
 */

const policy = vi.hoisted(() => ({
    value: { selfErase: 'request', holdDays: 3, notifyDuringHold: 'team-admins', selfExport: true } as {
        selfErase: 'immediate' | 'request' | 'none'
        holdDays: number
        notifyDuringHold: 'team-admins' | 'operators' | 'none'
        selfExport: boolean
    },
}))

vi.mock('@sssb/app-config/personal-data', async (importOriginal) => {
    const original = await importOriginal<{ personalData: object }>()
    return {
        ...original,
        personalData: {
            ...original.personalData,
            get policy() {
                return policy.value
            },
        },
    }
})

/** The app's declared storage (the identity seam's `ports`): the fixture declares none, so every port is in use. */
const storage = vi.hoisted(() => ({ value: undefined as 'none' | undefined }))

vi.mock('@sssb/app-config/identity', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    get ports() {
        return storage.value === undefined ? undefined : { storage: storage.value }
    },
}))

vi.mock('@sssb/app-config/seed', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    agreements: [
        {
            tenantSlug: 'harbor',
            kind: 'tos',
            version: 1,
            title: 'Terms of use',
            bodyMd: 'Be kind.',
            gating: 'advisory',
            preAcceptedByAllInTenant: true,
        },
    ],
}))

type World = ReturnType<typeof useDemoWorld>

const DAY_MS = 86_400_000

async function renderWorld(options: DemoWorldOptions = {}, timeZone?: string): Promise<{ current: World }> {
    const messages = mergeMessages(enFramework, await loadAppMessages('en'))
    const result = {} as { current: World }
    function Probe() {
        result.current = useDemoWorld(options)
        return null
    }
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const root = createRoot(document.createElement('div'))
    await act(async () => {
        root.render(
            <NextIntlClientProvider locale="en" messages={messages}>
                <DisplayTimeZoneProvider timeZone={timeZone}>
                    <Probe />
                </DisplayTimeZoneProvider>
            </NextIntlClientProvider>,
        )
    })
    unmounts.push(() => root.unmount())
    return result
}

const unmounts: Array<() => void> = []
const saved: Blob[] = []
const originals = { create: URL.createObjectURL, revoke: URL.revokeObjectURL, click: HTMLAnchorElement.prototype.click }

beforeEach(() => {
    policy.value = { selfErase: 'request', holdDays: 3, notifyDuringHold: 'team-admins', selfExport: true }
    saved.length = 0
    URL.createObjectURL = (blob: Blob | MediaSource) => {
        saved.push(blob as Blob)
        return 'blob:copy'
    }
    URL.revokeObjectURL = () => undefined
    HTMLAnchorElement.prototype.click = () => undefined
})

afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
    URL.createObjectURL = originals.create
    URL.revokeObjectURL = originals.revoke
    HTMLAnchorElement.prototype.click = originals.click
})

/** Sign in as someone, and run what they do. */
async function as(world: { current: World }, personId: string, action: (data: World['personalData']) => Promise<void>) {
    act(() => world.current.signIn(personId))
    await act(async () => action(world.current.personalData))
}

/** What a call that must be refused does: it rejects, and nothing it would have written is there. */
async function refused(
    world: { current: World },
    personId: string,
    action: (data: World['personalData']) => Promise<void>,
) {
    act(() => world.current.signIn(personId))
    let error: unknown = null
    await act(async () => {
        await action(world.current.personalData).catch((caught: unknown) => (error = caught))
    })
    expect(error).not.toBeNull()
}

describe('an erasure asked for under each policy', () => {
    it('waits for an operator when a person asks, and is held once an operator approves it', async () => {
        const world = await renderWorld()
        await as(world, 'fixture-crew', (data) => data.requestErase('cy.rigger@example.test'))
        expect(world.current.personalData.selfView?.erase).toMatchObject({ state: 'requested', canCancel: true })
        // Nobody is told of a hold that has not started.
        expect(world.current.notifications.filter((n) => n.kind === 'personal-data.erasure-held')).toEqual([])

        const requestId = world.current.personalData.selfView?.erase?.requestId ?? ''
        await as(world, 'fixture-steward', async (data) => {
            expect(data.operatorRows).toMatchObject([
                { requestId, state: 'requested', actions: ['approve', 'pause', 'cancel'] },
            ])
            await data.approve(requestId)
        })

        const held = world.current.personalData.operatorRows[0]
        expect(held).toMatchObject({ state: 'held', actions: ['pause', 'cancel'] })
        // The hold ends `holdDays` days on, on the WORLD clock.
        const worldNow = Date.parse(world.current.clock.worldNowIso)
        expect(Date.parse(held?.holdUntil ?? '')).toBe(worldNow + 3 * DAY_MS)
    })

    it('holds at once under immediate, and for an operator whatever the policy says', async () => {
        policy.value = { ...policy.value, selfErase: 'immediate' }
        const world = await renderWorld()
        await as(world, 'fixture-crew', (data) => data.requestErase('cy.rigger@example.test'))
        expect(world.current.personalData.selfView?.erase).toMatchObject({ state: 'held', canCancel: true })

        policy.value = { ...policy.value, selfErase: 'none' }
        const second = await renderWorld()
        await as(second, 'fixture-steward', (data) => data.requestEraseFor('fixture-hand'))
        expect(second.current.personalData.operatorRows).toMatchObject([
            { state: 'held', email: 'bo.deckhand@example.test' },
        ])
    })

    it('is not offered under none, and a person who asks anyway is refused', async () => {
        policy.value = { ...policy.value, selfErase: 'none' }
        const world = await renderWorld()
        await refused(world, 'fixture-crew', (data) => data.requestErase('cy.rigger@example.test'))
        expect(world.current.personalData.selfView?.offers.erase).toBe('none')
        expect(world.current.personalData.selfView?.erase).toBeNull()
    })

    it('refuses an address that does not match the account', async () => {
        const world = await renderWorld()
        await refused(world, 'fixture-crew', (data) => data.requestErase('someone.else@example.test'))
        expect(world.current.personalData.selfView?.erase).toBeNull()
    })

    it('tells the team admins and the operators once it is held, and never the person or the one who approved it', async () => {
        const world = await renderWorld()
        await as(world, 'fixture-crew', (data) => data.requestErase('cy.rigger@example.test'))
        const requestId = world.current.personalData.selfView?.erase?.requestId ?? ''
        await as(world, 'fixture-steward', (data) => data.approve(requestId))

        const told = world.current.notifications.filter((n) => n.kind === 'personal-data.erasure-held')
        // Cy's team's admins (Ada, and Bo who is staff in it); Di approved it, so is not told.
        expect(told.map((n) => n.recipientPersonId).sort()).toEqual(['fixture-hand', 'fixture-lead'])
        expect(told[0]?.payload).toEqual({
            requestId,
            email: 'cy.rigger@example.test',
            holdUntil: new Date(Date.parse(world.current.clock.worldNowIso) + 3 * DAY_MS).toISOString(),
        })
    })

    it('links a hold notice to the admin who may pause it, who can, and only while it is held', async () => {
        const world = await renderWorld()
        await as(world, 'fixture-steward', (data) => data.requestEraseFor('fixture-crew'))
        const requestId = world.current.personalData.operatorRows[0]?.requestId ?? ''

        act(() => world.current.signIn('fixture-lead'))
        expect(world.current.personalData.heldNotice(requestId)).toMatchObject({
            requestId,
            email: 'cy.rigger@example.test',
        })
        await as(world, 'fixture-lead', (data) => data.pause(requestId, 'handover'))
        // Nothing more for an admin to do on it, and not even a hint that it exists.
        expect(world.current.personalData.heldNotice(requestId)).toBeNull()
        expect(world.current.personalData.heldNotice('not-a-request')).toBeNull()
        // Fixture-limited is in another tenant.
        act(() => world.current.signIn('fixture-limited'))
        expect(world.current.personalData.heldNotice(requestId)).toBeNull()
    })
})

describe('who may move an erasure', () => {
    async function heldFor(personId: string) {
        const world = await renderWorld()
        await as(world, 'fixture-steward', (data) => data.requestEraseFor(personId))
        return { world, requestId: world.current.personalData.operatorRows[0]?.requestId ?? '' }
    }

    it('lets a team admin pause a held erasure of a member of their team, and an operator resume or cancel it', async () => {
        const { world, requestId } = await heldFor('fixture-crew')
        await as(world, 'fixture-lead', (data) => data.pause(requestId, 'handover'))
        act(() => world.current.signIn('fixture-steward'))
        expect(world.current.personalData.operatorRows).toMatchObject([
            { state: 'paused', pauseReason: 'handover', actions: ['resume', 'cancel'] },
        ])
        await as(world, 'fixture-steward', (data) => data.resume(requestId))
        expect(world.current.personalData.operatorRows[0]?.state).toBe('held')
        await as(world, 'fixture-steward', (data) => data.cancel(requestId))
        expect(world.current.personalData.operatorRows).toEqual([])
    })

    it('never lets a person pause the erasure of themselves', async () => {
        const { world, requestId } = await heldFor('fixture-lead')
        await refused(world, 'fixture-lead', (data) => data.pause(requestId, 'other'))
        act(() => world.current.signIn('fixture-steward'))
        expect(world.current.personalData.operatorRows[0]?.state).toBe('held')
    })

    it('refuses a team admin a request that is not held, a member of another team, and a pause without a code', async () => {
        const world = await renderWorld()
        await as(world, 'fixture-crew', (data) => data.requestErase('cy.rigger@example.test'))
        const requested = world.current.personalData.selfView?.erase?.requestId ?? ''
        // `requested`: a team admin pauses only a held one.
        await refused(world, 'fixture-lead', (data) => data.pause(requested, 'handover'))
        await as(world, 'fixture-steward', (data) => data.approve(requested))
        // Not a code.
        await refused(world, 'fixture-lead', (data) => data.pause(requested, 'Not A Code' as never))
        // Ada acting in annex: Cy is not a member of annex.
        act(() => world.current.signIn('fixture-lead'))
        act(() => world.current.setActiveOrgSlug('annex'))
        await act(async () => {
            await expect(world.current.personalData.pause(requested, 'handover')).rejects.toBeDefined()
        })
        // The other tenant's operators and members see none of it.
        act(() => world.current.signIn('fixture-limited'))
        expect(world.current.personalData.operatorRows).toEqual([])
    })

    it('lets a person cancel only an erasure they started, and only while it is requested or held', async () => {
        const world = await renderWorld()
        await as(world, 'fixture-crew', (data) => data.requestErase('cy.rigger@example.test'))
        expect(world.current.personalData.selfView?.erase?.canCancel).toBe(true)
        const requestId = world.current.personalData.selfView?.erase?.requestId ?? ''
        await as(world, 'fixture-steward', (data) => data.approve(requestId))
        await as(world, 'fixture-steward', (data) => data.pause(requestId, 'dispute'))
        // Paused: the operators' to move.
        act(() => world.current.signIn('fixture-crew'))
        expect(world.current.personalData.selfView?.erase).toMatchObject({ state: 'paused', canCancel: false })
        await refused(world, 'fixture-crew', (data) => data.cancelErase())
        await as(world, 'fixture-steward', (data) => data.resume(requestId))
        act(() => world.current.signIn('fixture-crew'))
        await as(world, 'fixture-crew', (data) => data.cancelErase())
        expect(world.current.personalData.selfView?.erase).toBeNull()

        // One an operator started is theirs to cancel.
        await as(world, 'fixture-steward', (data) => data.requestEraseFor('fixture-crew'))
        act(() => world.current.signIn('fixture-crew'))
        expect(world.current.personalData.selfView?.erase).toMatchObject({ state: 'held', canCancel: false })
        await refused(world, 'fixture-crew', (data) => data.cancelErase())
    })

    it('shows a person who is not an operator no operators screen', async () => {
        const world = await renderWorld()
        act(() => world.current.signIn('fixture-lead'))
        expect(world.current.personalData.isOperator).toBe(false)
        expect(world.current.personalData.operatorRows).toEqual([])
        expect(world.current.personalData.findPerson('cy.rigger@example.test')).toBeNull()
        await refused(world, 'fixture-lead', (data) => data.requestEraseFor('fixture-crew'))
        act(() => world.current.signIn('fixture-steward'))
        expect(world.current.personalData.isOperator).toBe(true)
        expect(world.current.personalData.findPerson(' Cy.Rigger@Example.test ')).toMatchObject({
            userId: 'fixture-crew',
            emails: ['cy.rigger@example.test'],
        })
    })
})

describe("a person's notification preferences", () => {
    // As the server's route refuses one: nobody may turn the operators' stuck-erasure alarm off (#568).
    it('keep no row for a kind nobody may turn off', async () => {
        const world = await renderWorld()
        act(() => world.current.signIn('fixture-steward'))
        act(() => world.current.toggleNotifPref('personal-data.erasure-stuck', 'in_app', false))
        act(() => world.current.toggleNotifPref('job.completed', 'email', false))
        expect(world.current.notifPrefs['fixture-steward:steward']).toEqual([
            { kind: 'job.completed', channel: 'email', enabled: false },
        ])
    })
})

describe('the run on the world clock', () => {
    async function heldCy(options: DemoWorldOptions = {}) {
        const world = await renderWorld(options)
        await as(world, 'fixture-steward', (data) => data.requestEraseFor('fixture-crew'))
        return { world, requestId: world.current.personalData.operatorRows[0]?.requestId ?? '' }
    }

    it('leaves a held erasure alone until its hold has passed, then erases the person', async () => {
        const onPersonErased = vi.fn()
        const { world } = await heldCy({ onPersonErased })
        // Cy has a notification of their own and one preference, and the world holds their acceptance of the terms.
        act(() => world.current.signIn('fixture-crew'))
        act(() => world.current.toggleNotifPref('job.completed', 'email', false))
        expect(world.current.acceptances.some((a) => a.userId === 'fixture-crew')).toBe(true)
        expect(world.current.directory.some((row) => row.personId === 'fixture-crew')).toBe(true)

        act(() => world.current.clock.advance(2 * DAY_MS))
        expect(world.current.allPeople.some((p) => p.id === 'fixture-crew')).toBe(true)
        expect(onPersonErased).not.toHaveBeenCalled()

        act(() => world.current.clock.advance(DAY_MS))
        // Gone from People, the member list, the sign-in picker; and their session ended with them.
        expect(world.current.allPeople.map((p) => p.id)).not.toContain('fixture-crew')
        expect(world.current.people.map((p) => p.key)).not.toContain('person:fixture-crew')
        expect(world.current.person).toBeNull()
        expect(world.current.notifPrefs['fixture-crew:depot']).toBeUndefined()
        expect(world.current.notifications.some((n) => n.recipientPersonId === 'fixture-crew')).toBe(false)
        expect(world.current.directory.some((row) => row.personId === 'fixture-crew')).toBe(false)
        act(() => world.current.signIn('fixture-crew'))
        expect(world.current.person).toBeNull()

        // The acceptance is KEPT, as evidence, under the pseudonym.
        const kept = world.current.acceptances.filter((a) => a.userId.startsWith('erased:'))
        expect(kept).toHaveLength(1)
        expect(world.current.acceptances.some((a) => a.userId === 'fixture-crew')).toBe(false)
        expect(onPersonErased).toHaveBeenCalledTimes(1)
        const call = onPersonErased.mock.calls[0]?.[0] as { personId: string; pseudonym: string; unlinked: string }
        expect(call.personId).toBe('fixture-crew')
        expect(call.pseudonym).toBe(kept[0]?.userId)
        expect(call.pseudonym).toMatch(/^erased:[0-9a-f-]{36}$/)
        expect(call.unlinked).toMatch(/^erased:[0-9a-f-]{36}$/)
        expect(call.unlinked).not.toBe(call.pseudonym)
    })

    it("forgets the erased person's second factor with them", async () => {
        const { world } = await heldCy()
        act(() => world.current.signIn('fixture-crew'))
        const started = await act(async () => world.current.secondFactorClient.startAuthenticator())
        if (started.status !== 'done') throw new Error('set-up did not start')
        const confirmed = await act(async () =>
            world.current.secondFactorClient.confirmAuthenticator(totpCode(started.value.secret, Date.now())),
        )
        expect(confirmed.status).toBe('done')
        expect(await world.current.authenticatorCode('person:fixture-crew')).not.toBeNull()

        act(() => world.current.clock.advance(3 * DAY_MS))
        expect(world.current.allPeople.map((p) => p.id)).not.toContain('fixture-crew')
        expect(await world.current.authenticatorCode('person:fixture-crew')).toBeNull()
    })

    it('puts the pseudonym where the audit trail named the person, and finds the kept acceptances by their address', async () => {
        const { world } = await heldCy()
        act(() => world.current.signIn('fixture-crew'))
        act(() => world.current.acceptAgreement('agr-harbor-tos'))
        act(() => world.current.clock.advance(4 * DAY_MS))
        // Nothing in the trail names Cy any more, and what they did is still there.
        expect(JSON.stringify(world.current.auditEntries)).not.toContain('fixture-crew')
        const acceptedRow = world.current.auditEntries.find((e) => e.action === 'agreement.accepted')
        expect(acceptedRow?.actorUserId).toMatch(/^erased:/)
        const erased = world.current.auditEntries.find((e) => e.action === 'personal-data.erased')
        expect(erased).toMatchObject({ subjectType: 'PersonalDataRequest' })
        // The operator's request: the erasure is recorded as the operator who started it.
        expect(erased?.actorUserId).toBe('fixture-steward')

        act(() => world.current.signIn('fixture-steward'))
        const hits = world.current.personalData.findAcceptances('Cy.Rigger@example.test')
        expect(hits).toHaveLength(1)
        expect(hits[0]?.acceptances.length).toBeGreaterThan(0)
        expect(world.current.personalData.findAcceptances('someone.else@example.test')).toEqual([])
        // And People has no one to find.
        expect(world.current.personalData.findPerson('cy.rigger@example.test')).toBeNull()
    })

    it('does not run a paused erasure, and runs it once resumed and due', async () => {
        const { world, requestId } = await heldCy()
        await as(world, 'fixture-steward', (data) => data.pause(requestId, 'legal-hold'))
        act(() => world.current.clock.advance(10 * DAY_MS))
        expect(world.current.allPeople.map((p) => p.id)).toContain('fixture-crew')
        await as(world, 'fixture-steward', (data) => data.resume(requestId))
        act(() => world.current.clock.runDue())
        expect(world.current.allPeople.map((p) => p.id)).not.toContain('fixture-crew')
    })

    it('is a no-op the second time: nothing more changes, and the person cannot be erased again', async () => {
        const { world } = await heldCy()
        act(() => world.current.clock.advance(4 * DAY_MS))
        const before = {
            acceptances: world.current.acceptances,
            audit: world.current.auditEntries,
            people: world.current.allPeople.length,
        }
        act(() => world.current.clock.advance(4 * DAY_MS))
        expect(world.current.acceptances).toEqual(before.acceptances)
        expect(world.current.auditEntries.length).toBe(before.audit.length)
        expect(world.current.allPeople).toHaveLength(before.people)
        await refused(world, 'fixture-steward', (data) => data.requestEraseFor('fixture-crew'))
        // Nobody is left to ask the operators about.
        expect(world.current.personalData.operatorRows).toEqual([])
    })

    it('removes someone who accepted an invitation, as it does a seeded person', async () => {
        const world = await renderWorld()
        act(() => world.current.signIn('fixture-lead'))
        await act(async () => world.current.sendInvite({ email: 'new.hand@example.test', role: 'member' }))
        const inviteId = world.current.invites[0]?.id ?? ''
        act(() => world.current.acceptInvite(inviteId, 'New Hand'))
        const newId = world.current.person?.id ?? ''
        expect(newId).not.toBe('')
        await as(world, 'fixture-steward', (data) => data.requestEraseFor(newId))
        act(() => world.current.clock.advance(4 * DAY_MS))
        expect(world.current.allPeople.map((p) => p.id)).not.toContain(newId)
        expect(world.current.acceptances.some((a) => a.userId === newId)).toBe(false)
    })

    it('starts over on a world reset', async () => {
        const { world } = await heldCy()
        act(() => world.current.clock.advance(4 * DAY_MS))
        act(() => world.current.resetWorld())
        expect(world.current.allPeople.map((p) => p.id)).toContain('fixture-crew')
        act(() => world.current.signIn('fixture-steward'))
        expect(world.current.personalData.operatorRows).toEqual([])
    })
})

describe("a copy of a person's data", () => {
    /** The saved copy, read back. */
    async function savedCopy(): Promise<Record<string, string>> {
        const blob = saved.at(-1)
        expect(blob?.type).toBe('application/zip')
        const bytes = new Uint8Array(await new Response(blob).arrayBuffer())
        return Object.fromEntries(Object.entries(unzipSync(bytes)).map(([path, data]) => [path, strFromU8(data)]))
    }

    it('is made at once, ready for 7 days, with a notice to the person', async () => {
        const world = await renderWorld()
        await as(world, 'fixture-crew', (data) => data.requestExport())
        const worldNow = Date.parse(world.current.clock.worldNowIso)
        const view = world.current.personalData.selfView
        expect(view?.export).toMatchObject({ state: 'done', tooLarge: false })
        expect(Date.parse(view?.export?.expiresAt ?? '')).toBe(worldNow + 7 * DAY_MS)
        const ready = world.current.notifications.filter((n) => n.kind === 'personal-data.export-ready')
        expect(ready.map((n) => n.recipientPersonId)).toEqual(['fixture-crew'])
        expect(ready[0]?.payload).toMatchObject({
            expiresAt: new Date(worldNow + 7 * DAY_MS).toISOString(),
        })

        // Expired a week on: it says so, and downloading saves nothing.
        act(() => world.current.clock.advance(8 * DAY_MS))
        act(() => world.current.signIn('fixture-crew'))
        expect(world.current.personalData.selfView?.export?.state).toBe('expired')
        act(() => world.current.personalData.downloadExport())
        expect(saved).toEqual([])
    })

    it("names the copy's last day in the demo's display zone in the email it sends, else the UTC day (#460)", async () => {
        const bodyOf = (world: { current: World }) =>
            world.current.mail.all.find((m) => m.subject === 'A copy of your data is ready')?.html ?? ''
        const zoned = await renderWorld({}, 'Asia/Tokyo')
        await as(zoned, 'fixture-crew', (data) => data.requestExport())
        const expires = Date.parse(zoned.current.clock.worldNowIso) + 7 * DAY_MS
        const shown = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeZone: 'Asia/Tokyo' }).format(expires)
        expect(bodyOf(zoned)).toContain(`until ${shown} GMT+9.`)

        const unzoned = await renderWorld()
        await as(unzoned, 'fixture-crew', (data) => data.requestExport())
        const utcDay = new Date(Date.parse(unzoned.current.clock.worldNowIso) + 7 * DAY_MS).toISOString().slice(0, 10)
        expect(bodyOf(unzoned)).toContain(`until ${utcDay}.`)
    })

    it('downloads as a zip of what the world holds about the person, and names neither the product nor the demo', async () => {
        const world = await renderWorld()
        act(() => world.current.signIn('fixture-crew'))
        act(() => world.current.toggleNotifPref('job.completed', 'email', false))
        await as(world, 'fixture-crew', (data) => data.requestExport())
        act(() => world.current.personalData.downloadExport())

        const files = await savedCopy()
        expect(Object.keys(files).sort()).toEqual([
            'README.html',
            'account.json',
            'sections/activity.json',
            'sections/agreements.json',
            'sections/inboundMail.json',
            'sections/jobs.json',
            'sections/notificationPreferences.json',
            'sections/notifications.json',
            'sections/peopleDirectory.json',
            'sections/personalTokens.json',
            'sections/schedules.json',
            'sections/webhookEndpoints.json',
        ])
        expect(JSON.parse(files['account.json'] ?? '')).toEqual({
            name: 'Cy Rigger',
            emails: ['cy.rigger@example.test'],
        })
        const agreements = JSON.parse(files['sections/agreements.json'] ?? '{}') as { title: string; rows: unknown[] }
        expect(agreements.title).toBe('Agreements')
        expect(agreements.rows).toEqual([
            { kind: 'tos', title: 'Terms of use', version: 1, accepted_at: expect.any(String), metadata: null },
        ])
        const prefs = JSON.parse(files['sections/notificationPreferences.json'] ?? '{}') as {
            teams: { team: { slug: string }; rows: unknown[] }[]
        }
        expect(prefs.teams).toMatchObject([
            { team: { slug: 'depot' }, rows: [{ kind: 'job.completed', channel: 'email', enabled: false }] },
        ])
        expect(files['README.html']).toContain('sections/agreements.json')
        // Nothing names the framework or the demo, and nothing is another person's.
        for (const [path, text] of Object.entries(files)) {
            expect(text, path).not.toMatch(/sssb|demo|simulat/i)
            expect(text, path).not.toContain('ada.keeper@example.test')
        }
        // Downloaded, so audited.
        expect(world.current.auditEntries.some((e) => e.action === 'personal-data.export-downloaded')).toBe(true)
    })

    it('is refused while an erasure of the person is open, and under a policy without copies', async () => {
        const world = await renderWorld()
        await as(world, 'fixture-crew', (data) => data.requestErase('cy.rigger@example.test'))
        await refused(world, 'fixture-crew', (data) => data.requestExport())
        expect(world.current.personalData.selfView?.export).toBeNull()
        // An operator asking for one for them is refused for the same reason.
        await refused(world, 'fixture-steward', (data) => data.requestExportFor('fixture-crew'))

        policy.value = { ...policy.value, selfExport: false }
        const noCopies = await renderWorld()
        await refused(noCopies, 'fixture-lead', (data) => data.requestExport())
        expect(noCopies.current.personalData.selfView?.offers.export).toBe(false)
    })

    it('is neither offered nor made where the app declares storage none, as its deployment keeps none', async () => {
        storage.value = 'none'
        try {
            const world = await renderWorld()
            act(() => world.current.signIn('fixture-crew'))
            expect(world.current.personalData.selfView?.offers.export).toBe(false)
            const codeOf = async (personId: string, action: (data: World['personalData']) => Promise<void>) => {
                act(() => world.current.signIn(personId))
                let code: unknown
                await act(async () => {
                    await action(world.current.personalData).catch(
                        (caught: unknown) => (code = (caught as { code?: unknown }).code),
                    )
                })
                return code
            }
            expect(await codeOf('fixture-crew', (data) => data.requestExport())).toBe('unavailable')
            expect(await codeOf('fixture-steward', (data) => data.requestExportFor('fixture-crew'))).toBe('unavailable')
            expect(world.current.auditEntries.some((e) => e.action === 'personal-data.export-requested')).toBe(false)
        } finally {
            storage.value = undefined
        }
    })

    it('holds the name the person saved, when an operator asks for it too', async () => {
        const world = await renderWorld()
        act(() => world.current.signIn('fixture-crew'))
        act(() => world.current.saveProfile({ name: 'Cy Renamed' }))
        await as(world, 'fixture-steward', (data) => data.requestExportFor('fixture-crew'))
        act(() => world.current.signIn('fixture-crew'))
        act(() => world.current.personalData.downloadExport())
        expect(JSON.parse((await savedCopy())['account.json'] ?? '')).toMatchObject({ name: 'Cy Renamed' })
    })

    it('can be asked for by an operator, and is never downloaded by one', async () => {
        const world = await renderWorld()
        await as(world, 'fixture-steward', (data) => data.requestExportFor('fixture-crew'))
        // The copy is the person's: they are told, and see it.
        expect(
            world.current.notifications.some(
                (n) => n.kind === 'personal-data.export-ready' && n.recipientPersonId === 'fixture-crew',
            ),
        ).toBe(true)
        // The operator has no copy of their own, and no way to reach Cy's: nothing is saved.
        act(() => world.current.signIn('fixture-steward'))
        expect(world.current.personalData.selfView?.export).toBeNull()
        act(() => world.current.personalData.downloadExport())
        expect(saved).toEqual([])
        expect(Object.keys(world.current.personalData).filter((key) => /download/i.test(key))).toEqual([
            'downloadExport',
        ])

        act(() => world.current.signIn('fixture-crew'))
        expect(world.current.personalData.selfView?.export?.state).toBe('done')
        act(() => world.current.personalData.downloadExport())
        expect(saved).toHaveLength(1)
    })
})
