import { MantineProvider } from '@mantine/core'
import { loadAppMessages } from '@sssb/app-config/messages'
import { people } from '@sssb/app-config/seed'
import { NextIntlClientProvider } from 'next-intl'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { totpCode } from '../core/totp'
import enFramework from '../i18n/messages/en.json'
import { mergeMessages } from '../i18n/messages'
import type { DemoWorldOptions } from './contracts'
import { DemoShell } from './shell'
import { useDemoWorld } from './world'

/**
 * The profile of the static demo shows the "Personal API tokens" section over the world's token twin: a mint shows the
 * token's fake text once, the list shows it, and a revoke goes through the section's own confirmation. Where a second
 * factor is required, a stale one is asked for a code before a mint, as the server's route asks it.
 */

type World = ReturnType<typeof useDemoWorld>
const PERSON = people[0]!.id

const unmounts: Array<() => void> = []
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
    document.body.innerHTML = ''
    window.location.hash = ''
    vi.useRealTimers()
})

async function mount(options: DemoWorldOptions = {}, personalTokens = true) {
    vi.useFakeTimers({ toFake: ['Date'] })
    const messages = mergeMessages(enFramework, await loadAppMessages('en'))
    const world = {} as { current: World }
    function Harness() {
        world.current = useDemoWorld(options)
        return (
            <DemoShell
                world={world.current}
                locale="en"
                onLocaleChange={() => undefined}
                welcome={<p data-testid="welcome" />}
                nav={<span data-testid="app-nav" />}
                dashboard={() => <p data-testid="dashboard" />}
                extraTabs={[]}
                appName="Fixture"
                personalTokens={personalTokens}
            />
        )
    }
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    await act(async () => {
        root.render(
            <NextIntlClientProvider locale="en" messages={messages}>
                <MantineProvider>
                    <Harness />
                </MantineProvider>
            </NextIntlClientProvider>,
        )
    })
    unmounts.push(() => root.unmount())
    const byId = (testId: string) => document.body.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
    return { world, byId }
}

const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))))
const run = async (change: () => unknown) => {
    await act(async () => void (await change()))
    await settle()
    await settle()
}
const typeInto = (field: HTMLInputElement, value: string) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
}

async function toProfile(world: { current: World }) {
    await run(() => world.current.signIn(PERSON))
    await run(() => void (window.location.hash = '#/profile'))
}

/** Fills the section's form and submits it. */
async function submitMint(byId: (id: string) => HTMLElement | null, label: string) {
    const field = byId('personal-tokens-form')!.querySelector<HTMLInputElement>('input')!
    await run(() => typeInto(field, label))
    await run(() => byId('personal-tokens-create')!.click())
}

describe("the static demo's profile and personal API tokens", () => {
    it('shows the section, after "Your data", and mints and revokes through it', async () => {
        const { world, byId } = await mount()
        await toProfile(world)
        const section = byId('personal-tokens')!
        expect(section).not.toBeNull()
        expect(section.compareDocumentPosition(byId('your-data')!) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy()
        expect(byId('personal-tokens-empty')).not.toBeNull()

        await submitMint(byId, 'my laptop')
        expect(byId('personal-tokens-secret-text')?.textContent).toBe('demo-token-1-not-real')
        const rows = document.body.querySelectorAll('[data-testid="personal-tokens-row"]')
        expect(rows).toHaveLength(1)
        expect(rows[0]!.textContent).toContain('my laptop')
        expect(rows[0]!.getAttribute('data-state')).toBe('active')

        // The text goes when the person is done with it, and is in no list.
        await run(() => byId('personal-tokens-done')!.click())
        expect(byId('personal-tokens-secret')).toBeNull()
        expect(byId('personal-tokens')!.textContent).not.toContain('demo-token-1')

        await run(() => byId('personal-tokens-revoke')!.click())
        await run(() => byId('personal-tokens-revoke-yes')!.click())
        expect(byId('personal-tokens-row')!.getAttribute('data-state')).toBe('revoked')
        expect(byId('personal-tokens-revoke')).toBeNull()
        expect(world.current.tokens[0]).toMatchObject({ revokedReason: 'owner' })
    })

    it('shows the reason a refused mint gives, in the section', async () => {
        const { world, byId } = await mount()
        await toProfile(world)
        for (let i = 0; i < 25; i++) {
            act(() => void world.current.personalTokens.mint({ label: `t${i}`, expiresInDays: 30 }))
        }
        await submitMint(byId, 'one more')
        expect(byId('personal-tokens-error')?.textContent).toBe(enFramework.personalTokens.errors['too-many'])
        expect(byId('personal-tokens-secret')).toBeNull()
    })

    it('asks a stale second factor for a code before a mint, and mints once it is given', async () => {
        const { world, byId } = await mount({ secondFactor: 'all' })
        await run(() => world.current.signIn(PERSON))
        let secret = ''
        await run(async () => {
            const started = await world.current.secondFactorClient.startAuthenticator()
            if (started.status !== 'done') throw new Error('could not start')
            secret = started.value.secret
            await world.current.secondFactorClient.confirmAuthenticator(totpCode(secret, Date.now()))
        })
        await run(() => world.current.selectPerson(`person:${PERSON}`))
        vi.setSystemTime(Date.now() + 20 * 60_000)
        await run(() => void (window.location.hash = '#/profile'))

        await submitMint(byId, 'my laptop')
        expect(byId('confirm-identity')).not.toBeNull()
        expect(world.current.tokens).toHaveLength(0)
        await run(() => typeInto(byId('confirm-identity-code') as HTMLInputElement, totpCode(secret, Date.now())))
        await run(() =>
            byId('confirm-identity')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
        )
        expect(world.current.tokens).toHaveLength(1)
        expect(byId('personal-tokens-secret-text')?.textContent).toBe('demo-token-1-not-real')
    })

    it('mints with no code where no second factor is required, however old the session', async () => {
        const { world, byId } = await mount()
        await toProfile(world)
        vi.setSystemTime(Date.now() + 60 * 60_000)
        await submitMint(byId, 'my laptop')
        expect(byId('confirm-identity')).toBeNull()
        expect(world.current.tokens).toHaveLength(1)
    })

    it('shows no section on the profile, and offers no way to mint, unless the app asks for it', async () => {
        const { world, byId } = await mount({}, false)
        await toProfile(world)
        expect(byId('your-data')).not.toBeNull()
        expect(byId('personal-tokens')).toBeNull()
    })

    it("starts afresh for the next person: another person's just-made token is not shown to them", async () => {
        const { world, byId } = await mount()
        // The other person was last on their profile, where the Simulator's switch returns them.
        await run(() => world.current.signIn(people[1]!.id))
        await run(() => void (window.location.hash = '#/profile'))
        await toProfile(world)
        await submitMint(byId, 'my laptop')
        expect(byId('personal-tokens-secret-text')?.textContent).toBe('demo-token-1-not-real')
        // The Simulator's "become this person", on the same route.
        await run(() => world.current.selectPerson(`person:${people[1]!.id}`))
        expect(world.current.route).toBe('profile')
        expect(byId('personal-tokens')).not.toBeNull()
        expect(byId('personal-tokens-secret')).toBeNull()
        expect(byId('personal-tokens-empty')).not.toBeNull()
    })

    it("judges a token's status by the world's clock: a day's token reads expired two days on, with no Revoke", async () => {
        const { world, byId } = await mount()
        await toProfile(world)
        await run(() => void world.current.personalTokens.mint({ label: 'short', expiresInDays: 1 }))
        expect(byId('personal-tokens-row')!.getAttribute('data-state')).toBe('active')
        await run(() => world.current.clock.advance(2 * 86_400_000))
        expect(byId('personal-tokens-row')!.getAttribute('data-state')).toBe('expired')
        expect(byId('personal-tokens-revoke')).toBeNull()
    })

    it('reads the same clock as the twin, however long the page has been open', async () => {
        const { world, byId } = await mount()
        await toProfile(world)
        // Real time moves on after the page mounted: the world's display instant stays where the page loaded, the twin's
        // does not.
        vi.setSystemTime(Date.now() + 3 * 3_600_000)
        await run(() => void world.current.personalTokens.mint({ label: 'thirty', expiresInDays: 30 }))
        // Thirty days and an hour on, by the world's advance: past the token's expiry by the twin's clock.
        await run(() => world.current.clock.advance(30 * 86_400_000 + 3_600_000))
        expect(world.current.personalTokens.list()[0]?.expiresAt).toBeDefined()
        expect(Date.parse(world.current.personalTokens.list()[0]!.expiresAt!)).toBeLessThan(
            world.current.personalTokens.nowMs(),
        )
        expect(byId('personal-tokens-row')!.getAttribute('data-state')).toBe('expired')
        expect(byId('personal-tokens-revoke')).toBeNull()
    })

    it('refuses a bad label at once, before it asks a stale second factor for a code', async () => {
        const { world, byId } = await mount({ secondFactor: 'all' })
        await run(() => world.current.signIn(PERSON))
        await run(async () => {
            const started = await world.current.secondFactorClient.startAuthenticator()
            if (started.status !== 'done') throw new Error('could not start')
            await world.current.secondFactorClient.confirmAuthenticator(totpCode(started.value.secret, Date.now()))
        })
        await run(() => world.current.selectPerson(`person:${PERSON}`))
        vi.setSystemTime(Date.now() + 20 * 60_000)
        await run(() => void (window.location.hash = '#/profile'))

        await submitMint(byId, 'bell\u0007')
        expect(byId('confirm-identity')).toBeNull()
        expect(byId('personal-tokens-error')?.textContent).toBe(enFramework.personalTokens.errors['invalid-label'])
        expect(world.current.tokens).toHaveLength(0)
    })
})
