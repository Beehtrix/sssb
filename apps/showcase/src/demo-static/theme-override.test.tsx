import { Button, type MantineThemeOverride } from '@mantine/core'
import { loadAppMessages } from '@sssb/app-config/messages'
import { mergeMessages } from '@sssb/kit/i18n/messages'
import enFramework from '@sssb/kit/i18n/messages/en.json'
import { DemoShell } from '@sssb/kit/demo-static/shell'
import { useDemoWorld } from '@sssb/kit/demo-static/world'
import { getTenantTheme } from '@sssb/kit/theme'
import { NextIntlClientProvider } from 'next-intl'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'

/**
 * The static demo takes the app's own theme parts that the identity seam's `themeOverride` (plain data) cannot carry,
 * as `DemoShell`'s `themeOverride`: a component's `vars` function, its `classNames`, a variant colour resolver. Here
 * against this app's own world and tokens, which the override leaves as they are.
 */
const OVERRIDE: MantineThemeOverride = {
    variantColorResolver: (input) => ({
        background: input.variant === 'brand' ? 'rgb(10, 20, 30)' : 'black',
        hover: 'black',
        color: 'white',
        border: 'none',
    }),
    components: {
        Button: Button.extend({
            vars: () => ({ root: { '--button-height': '44px' } }),
            classNames: { root: 'app-button' },
        }),
    },
}

function Demo() {
    const world = useDemoWorld({})
    return (
        <DemoShell
            world={world}
            locale="en"
            onLocaleChange={() => undefined}
            welcome={<Button variant="brand" data-testid="brand-button" />}
            nav={<span />}
            dashboard={() => <p />}
            extraTabs={[]}
            appName="App"
            themeOverride={OVERRIDE}
            overlays={<div data-testid="app-overlay" />}
        />
    )
}

const unmounts: Array<() => void> = []
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
})

describe("the static demo's theme override", () => {
    it("reaches the page, under the app's own tokens", async () => {
        const messages = mergeMessages(enFramework, await loadAppMessages('en'))
        ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
        const container = document.createElement('div')
        document.body.append(container)
        const root = createRoot(container)
        await act(async () => {
            root.render(
                <NextIntlClientProvider locale="en" messages={messages}>
                    <Demo />
                </NextIntlClientProvider>,
            )
        })
        unmounts.push(() => {
            root.unmount()
            container.remove()
        })
        const button = container.querySelector<HTMLElement>('[data-testid="brand-button"]')!
        expect(button.style.getPropertyValue('--button-bg')).toBe('rgb(10, 20, 30)')
        expect(button.style.getPropertyValue('--button-height')).toBe('44px')
        expect(button.classList.contains('app-button')).toBe(true)
        // The overlays render once, and the app's primary color is the one it has without the override.
        expect(container.querySelectorAll('[data-testid="app-overlay"]')).toHaveLength(1)
        const css = [...document.querySelectorAll('style')].map((style) => style.textContent ?? '').join('\n')
        expect(css).toContain(`--mantine-primary-color-filled: var(--mantine-color-${getTenantTheme().primaryColor}-`)
    })
})
