import { loadAppMessages } from '@sssb/app-config/messages'
import { MantineProvider } from '@mantine/core'
import { NextIntlClientProvider } from 'next-intl'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import enFramework from '../../i18n/messages/en.json'
import { mergeMessages } from '../../i18n/messages'
import { SimulatorPanel } from './simulator-panel'

/**
 * The Simulator's language switch follows the app's active locale set (safeinsights/sssb#118): an app whose identity
 * seam registers one locale has nothing to switch between, so the panel shows no switch even when its host wires one.
 */

vi.mock('@sssb/app-config/identity', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    locales: ['en'],
    defaultLocale: 'en',
}))

const unmounts: Array<() => void> = []
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
    window.localStorage.clear()
})

describe('SimulatorPanel: one locale', () => {
    it('shows no language switch, though the host wires one', async () => {
        const messages = mergeMessages(enFramework, await loadAppMessages('en'))
        ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
        window.localStorage.setItem('app-simulator-collapsed', 'false')
        const container = document.createElement('div')
        document.body.append(container)
        const root = createRoot(container)
        await act(async () => {
            root.render(
                <NextIntlClientProvider locale="en" messages={messages}>
                    <MantineProvider>
                        <SimulatorPanel
                            people={[]}
                            viewpoint={null}
                            signedIn={false}
                            onSelect={() => {}}
                            onLocaleChange={() => {}}
                        />
                    </MantineProvider>
                </NextIntlClientProvider>,
            )
        })
        unmounts.push(() => {
            root.unmount()
            container.remove()
        })
        expect(container.querySelector('[data-testid="simulator-collapse"]')).not.toBeNull()
        expect(container.querySelector('[data-testid="simulator-locale"]')).toBeNull()
    })
})
