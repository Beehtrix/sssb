import { MantineProvider } from '@mantine/core'
import { loadAppMessages } from '@sssb/app-config/messages'
import { NextIntlClientProvider } from 'next-intl'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import type { CoachmarkSetting } from '../components/simulator/simulator-panel'
import enFramework from '../i18n/messages/en.json'
import { mergeMessages } from '../i18n/messages'
import { DemoShell } from './shell'
import { useDemoWorld } from './world'

/**
 * The Simulator's coachmark in the static demo (safeinsights/sssb#544): the app's `coachmark` prop reaches the panel,
 * and a function of it is asked with the hash route, without its `#/`, query included.
 */

const unmounts: Array<() => void> = []
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
    window.location.hash = ''
    window.localStorage.clear()
})

async function mount(coachmark?: CoachmarkSetting) {
    const messages = mergeMessages(enFramework, await loadAppMessages('en'))
    function Harness() {
        const world = useDemoWorld({})
        return (
            <DemoShell
                world={world}
                locale="en"
                onLocaleChange={() => undefined}
                welcome={<p data-testid="welcome" />}
                nav={<span />}
                dashboard={() => <p data-testid="dashboard" />}
                extraTabs={[]}
                appName="Fixture"
                {...(coachmark === undefined ? {} : { coachmark })}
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
    return container
}

const mark = (container: HTMLElement) => container.querySelector('[data-testid="simulator-coachmark"]')
const route = (hash: string) =>
    act(async () => {
        window.location.hash = hash
        window.dispatchEvent(new HashChangeEvent('hashchange'))
        await new Promise((resolve) => setTimeout(resolve, 0))
    })

describe('DemoShell: the coachmark', () => {
    it('shows it where it always sat when the app says nothing', async () => {
        const container = await mount()
        expect(mark(container)?.getAttribute('data-placement')).toBe('top-end')
    })

    it('shows none for `false`', async () => {
        const container = await mount(false)
        expect(mark(container)).toBeNull()
        expect(container.querySelector('[data-testid="simulator-pill"]')).not.toBeNull()
    })

    it("asks the app's function with the hash route, query included, and follows the route", async () => {
        const asked: string[] = []
        const container = await mount((at) => {
            asked.push(at)
            return at.startsWith('tickets/') ? false : { placement: 'top-end' }
        })
        expect(mark(container)).not.toBeNull()
        await route('#/tickets/T-7?tab=notes')
        expect(mark(container)).toBeNull()
        expect(asked).toContain('tickets/T-7?tab=notes')
        await route('#/dashboard')
        expect(mark(container)).not.toBeNull()
    })
})
