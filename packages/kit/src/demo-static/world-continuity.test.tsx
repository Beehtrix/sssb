import { loadAppMessages } from '@sssb/app-config/messages'
import { NextIntlClientProvider } from 'next-intl'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import enFramework from '../i18n/messages/en.json'
import { mergeMessages } from '../i18n/messages'
import { go } from './hash-route'
import { useDemoWorld } from './world'

/**
 * The static demo remembers a person's page and team, so the Simulator's People tab brings them back to it
 * (safeinsights/sssb#662). The welcome route and the sign-in route show the welcome screen to a signed-in person, and
 * visiting them must not replace the page they were on. In the fixture, `fixture-lead` is on `depot` and `annex`.
 */

type World = ReturnType<typeof useDemoWorld>

const LEAD = 'fixture-lead'
const CREW = 'fixture-crew'

async function renderWorld(): Promise<{ current: World }> {
    const messages = mergeMessages(enFramework, await loadAppMessages('en'))
    const result = {} as { current: World }
    function Probe() {
        result.current = useDemoWorld()
        return null
    }
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const root = createRoot(document.createElement('div'))
    await act(async () => {
        root.render(
            <NextIntlClientProvider locale="en" messages={messages}>
                <Probe />
            </NextIntlClientProvider>,
        )
    })
    unmounts.push(() => root.unmount())
    return result
}

const unmounts: Array<() => void> = []
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
    window.location.hash = ''
})

/** Moves to a route and lets the hash change reach the world, and the continuity effect run, before anything is read. */
async function visit(route: string): Promise<void> {
    await act(async () => {
        go(route)
        await new Promise((resolve) => setTimeout(resolve, 0))
    })
}

/** Selects a person in the Simulator, as its People tab does. */
async function select(world: { current: World }, personId: string): Promise<void> {
    await act(async () => {
        world.current.selectPerson(`person:${personId}`)
        await new Promise((resolve) => setTimeout(resolve, 0))
    })
}

describe("the demo's continuity across the welcome route", () => {
    it('brings a person back to their page after a visit to #/, then a switch away and back', async () => {
        const world = await renderWorld()
        await act(async () => world.current.signIn(LEAD))
        await visit('org')
        await visit('')
        // A visit to the welcome route changes nothing about where they are: it is a visit to the welcome screen.
        expect(world.current.route).toBe('')
        await select(world, CREW)
        await select(world, LEAD)
        expect(world.current.person?.id).toBe(LEAD)
        expect(world.current.route).toBe('org')
    })

    it('keeps the page across the sign-in route too, query and all', async () => {
        const world = await renderWorld()
        await act(async () => world.current.signIn(LEAD))
        await visit('profile?from=menu')
        await visit('signin?x=1')
        await select(world, CREW)
        await select(world, LEAD)
        expect(world.current.route).toBe('profile?from=menu')
    })

    it('lands a person who was only ever on #/ on the dashboard', async () => {
        const world = await renderWorld()
        await act(async () => world.current.signIn(LEAD))
        await visit('')
        await select(world, CREW)
        await select(world, LEAD)
        expect(world.current.route).toBe('dashboard')
    })

    it('lands a person who was only ever on the sign-in route on the dashboard, not on the sign-in route', async () => {
        const world = await renderWorld()
        await act(async () => world.current.signIn(LEAD))
        await visit('signin')
        await select(world, CREW)
        await select(world, LEAD)
        expect(world.current.route).toBe('dashboard')
    })

    it('still follows the team while the welcome route is showing', async () => {
        const world = await renderWorld()
        await act(async () => world.current.signIn(LEAD))
        await visit('org')
        await visit('')
        await act(async () => world.current.setActiveOrgSlug('annex'))
        await select(world, CREW)
        await select(world, LEAD)
        expect(world.current.activeOrgSlug).toBe('annex')
        expect(world.current.route).toBe('org')
    })

    it('remembers the newest page, not the first, once they are back on one', async () => {
        const world = await renderWorld()
        await act(async () => world.current.signIn(LEAD))
        await visit('org')
        await visit('')
        await visit('profile')
        await select(world, CREW)
        await select(world, LEAD)
        expect(world.current.route).toBe('profile')
    })
})
