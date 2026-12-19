import { MantineProvider } from '@mantine/core'
import { loadAppMessages } from '@sssb/app-config/messages'
import { people } from '@sssb/app-config/seed'
import { NextIntlClientProvider } from 'next-intl'
import { act, type ComponentType } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import type { AppFrameProps } from '../components/app-frame'
import { totpCode } from '../core/totp'
import enFramework from '../i18n/messages/en.json'
import { mergeMessages } from '../i18n/messages'
import type { DemoWorldOptions } from './contracts'
import { DemoShell } from './shell'
import { useDemoWorld } from './world'

/**
 * The static demo where a second factor is required: which sessions are pending, and that the shell gives a pending
 * person the security screen and nothing else.
 */

type World = ReturnType<typeof useDemoWorld>
const PERSON = people[0]!.id

const unmounts: Array<() => void> = []
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
    window.location.hash = ''
})

/** An app's page frame, around the page: enough to see whether a page is framed. */
function Frame({ userMenu, children }: AppFrameProps) {
    return (
        <div data-testid="frame">
            {userMenu}
            {children}
        </div>
    )
}

async function mount(options: DemoWorldOptions = {}, frame?: ComponentType<AppFrameProps>) {
    const messages = mergeMessages(enFramework, await loadAppMessages('en'))
    const world = {} as { current: World }
    function Harness() {
        // The test reads the world the harness rendered with, as the other shell tests do.
        // eslint-disable-next-line react-hooks/immutability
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
                {...(frame ? { frame } : {})}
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
    unmounts.push(() => {
        root.unmount()
        container.remove()
    })
    const there = (testId: string) => container.querySelector(`[data-testid="${testId}"]`) !== null
    const byId = (testId: string) => container.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
    const press = async (testId: string) => {
        const element = byId(testId)
        if (!element) throw new Error(`no ${testId} on the screen`)
        await run(() => element.click())
    }
    const typeCode = async (code: string) => {
        const field = byId('confirm-identity-code') as HTMLInputElement
        await run(() => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, code)
            field.dispatchEvent(new Event('input', { bubbles: true }))
        })
        await run(() =>
            byId('confirm-identity')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
        )
    }
    return { world, there, byId, press, typeCode }
}

/** Lets the hash change the shell makes reach its router. */
const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))))
const run = async (change: () => unknown) => {
    await act(async () => void (await change()))
    await settle()
}

/** Sets up an authenticator for the signed-in person and answers its secret. */
async function enrol(world: { current: World }): Promise<string> {
    let secret = ''
    await run(async () => {
        const started = await world.current.secondFactorClient.startAuthenticator()
        if (started.status !== 'done') throw new Error('could not start')
        secret = started.value.secret
        await world.current.secondFactorClient.confirmAuthenticator(totpCode(secret, Date.now()))
    })
    return secret
}

describe('the static demo with a required second factor', () => {
    it('requires none unless asked', async () => {
        const { world, there } = await mount()
        await run(() => world.current.signIn(PERSON))
        expect(world.current.pendingSecondFactor).toBe(false)
        expect(there('dashboard')).toBe(true)
    })

    it('keeps a person who passed none on the security screen, whatever route they ask for', async () => {
        const { world, there } = await mount({ secondFactor: 'all' })
        await run(() => world.current.signIn(PERSON))
        expect(world.current.pendingSecondFactor).toBe(true)
        expect(window.location.hash).toBe('#/security')
        expect(there('security-pending-lead')).toBe(true)
        for (const gone of ['dashboard', 'app-nav', 'user-menu']) expect(there(gone), gone).toBe(false)
        await run(() => void (window.location.hash = '#/profile'))
        expect(window.location.hash).toBe('#/security')
    })

    it('makes a person who removes their only factor pending again, as the server does, whatever the session passed', async () => {
        const { world } = await mount({ secondFactor: 'all' })
        await run(() => world.current.signIn(PERSON))
        let secret = ''
        let backupCode = ''
        await run(async () => {
            const started = await world.current.secondFactorClient.startAuthenticator()
            if (started.status !== 'done') throw new Error('could not start')
            secret = started.value.secret
            const confirmed = await world.current.secondFactorClient.confirmAuthenticator(totpCode(secret, Date.now()))
            if (confirmed.status !== 'done') throw new Error('could not confirm')
            backupCode = confirmed.value.backupCodes[0]!
        })
        await run(async () => {
            const step = await world.current.secondFactorClient.verify()
            if (step.status === 'confirm') await step.confirm({ code: totpCode(secret, Date.now() + 30_000) })
        })
        expect(world.current.pendingSecondFactor).toBe(false)
        // The removal's code (a backup code: each app code is good once) refreshes what the session passed.
        await run(async () => {
            const step = await world.current.secondFactorClient.removeAuthenticator()
            if (step.status === 'confirm') await step.confirm({ code: backupCode, kind: 'backup' })
        })
        expect((await world.current.secondFactorClient.read()).factors).toEqual([])
        expect(world.current.pendingSecondFactor).toBe(true)
    })

    it('still sends them back when the hash moves again before the first move is heard', async () => {
        const { world } = await mount({ secondFactor: 'all' })
        await run(() => world.current.signIn(PERSON))
        // Away and back to another screen in one turn: the route never reads the security screen in between.
        await run(() => {
            window.location.hash = '#/org'
            window.location.hash = '#/profile'
        })
        expect(window.location.hash).toBe('#/security')
    })

    it('records the factor at the sign-in code, never at set-up, and drops it with the session', async () => {
        const { world, there } = await mount({ secondFactor: 'all' })
        await run(() => world.current.signIn(PERSON))
        const secret = await enrol(world)
        expect(world.current.pendingSecondFactor).toBe(true)
        await run(() => world.current.signOut())
        await run(() => world.current.signIn(PERSON))
        await run(() => world.current.verifySignIn(PERSON, 'authenticator', totpCode(secret, Date.now() + 30_000)))
        expect(world.current.pendingSecondFactor).toBe(false)
        expect(there('app-nav')).toBe(true)
    })

    it('lets a pending person with an app give a code on the security screen and continue where they were going', async () => {
        const { world, there, byId, press, typeCode } = await mount({ secondFactor: 'all' })
        await run(() => world.current.signIn(PERSON))
        await run(() => void (window.location.hash = '#/profile'))
        // Set up on the screen itself, so the screen knows the app is there.
        await press('security-set-up')
        const secret = byId('security-secret')!.textContent!.trim()
        const field = byId('security-code') as HTMLInputElement
        await run(() => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
                field,
                totpCode(secret, Date.now()),
            )
            field.dispatchEvent(new Event('input', { bubbles: true }))
        })
        await run(() => field.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
        await press('security-backup-saved')
        await press('security-done')
        expect(world.current.pendingSecondFactor).toBe(true)
        await press('security-verify')
        await typeCode('000000')
        expect(world.current.pendingSecondFactor).toBe(true)
        await typeCode(totpCode(secret, Date.now() + 30_000))
        expect(world.current.pendingSecondFactor).toBe(false)
        // Signed in to this session, without signing in again: the screen offers the way on.
        expect(world.current.person?.id).toBe(PERSON)
        expect(byId('security-continue')?.getAttribute('href')).toBe('#/profile')
        expect(there('security-sign-in-again')).toBe(false)
        expect(there('app-nav')).toBe(true)
    })

    it("ends the session's factor at sign-out and at the next sign-in", async () => {
        const { world } = await mount({ secondFactor: 'all' })
        await run(() => world.current.signIn(PERSON))
        await enrol(world)
        await run(() => world.current.selectPerson(`person:${PERSON}`))
        expect(world.current.pendingSecondFactor).toBe(false)
        await run(() => world.current.signOut())
        // The picker asks for a code, so nobody is signed in on the factor the session before passed.
        await run(() => world.current.signIn(PERSON))
        expect(world.current.person).toBeNull()
    })

    it('stands in for the sign-in when the Simulator becomes a person with a factor set up, and only then', async () => {
        const { world } = await mount({ secondFactor: 'all' })
        await run(() => world.current.selectPerson(`person:${PERSON}`))
        expect(world.current.pendingSecondFactor).toBe(true)
        await enrol(world)
        await run(() => world.current.selectPerson(`person:${PERSON}`))
        expect(world.current.pendingSecondFactor).toBe(false)
    })

    it('keeps the way on when the frame appears around the security page as the code is taken', async () => {
        const { world, there, byId, press, typeCode } = await mount({ secondFactor: 'all' }, Frame)
        await run(() => world.current.signIn(PERSON))
        await run(() => void (window.location.hash = '#/profile'))
        expect(window.location.hash).toBe('#/security')
        expect(there('frame')).toBe(false)
        const pendingScreen = byId('security-screen')
        await press('security-set-up')
        const secret = byId('security-secret')!.textContent!.trim()
        const field = byId('security-code') as HTMLInputElement
        await run(() => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
                field,
                totpCode(secret, Date.now()),
            )
            field.dispatchEvent(new Event('input', { bubbles: true }))
        })
        await run(() => field.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
        // While pending, the page is the same screen throughout: its backup codes are never lost to a remount.
        expect(there('security-backup-codes')).toBe(true)
        expect(byId('security-screen')).toBe(pendingScreen)
        await press('security-backup-saved')
        await press('security-done')
        await press('security-verify')
        await typeCode(totpCode(secret, Date.now() + 30_000))
        expect(world.current.pendingSecondFactor).toBe(false)
        // The frame is there now, around a screen mounted again, and the screen still offers the way on.
        expect(there('frame')).toBe(true)
        expect(byId('frame')!.querySelector('[data-testid="security-screen"]')).not.toBeNull()
        expect(byId('security-continue')?.getAttribute('href')).toBe('#/profile')
        // The keyboard's place is the new screen's heading, not the page's body, which the old screen's field left.
        expect(document.activeElement?.tagName).toBe('H1')
        expect(byId('frame')!.contains(document.activeElement)).toBe(true)
        // Once the person leaves the page, it is forgotten: a later visit offers no Continue.
        await run(() => void (window.location.hash = '#/dashboard'))
        await run(() => void (window.location.hash = '#/security'))
        expect(there('security-continue')).toBe(false)
        expect(there('security-home')).toBe(true)
    })

    it("never hands one person's way on to another who is shown the security page next", async () => {
        const other = people[1]!.id
        const { world, there } = await mount({ secondFactor: { some: { people: (p) => p.userId === PERSON } } }, Frame)
        // The other person was last on the security page, so the Simulator returns them there.
        await run(() => world.current.selectPerson(`person:${other}`))
        await run(() => void (window.location.hash = '#/security'))
        await run(() => world.current.selectPerson(`person:${PERSON}`))
        expect(world.current.pendingSecondFactor).toBe(true)
        await enrol(world)
        await run(() => world.current.selectPerson(`person:${PERSON}`))
        expect(world.current.pendingSecondFactor).toBe(false)
        expect(there('security-continue')).toBe(true)
        await run(() => world.current.selectPerson(`person:${other}`))
        expect(world.current.person?.id).toBe(other)
        expect(window.location.hash).toBe('#/security')
        expect(there('security-screen')).toBe(true)
        expect(there('security-continue')).toBe(false)
    })
})
