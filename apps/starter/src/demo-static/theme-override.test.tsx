import { Button, type MantineThemeOverride, useMantineTheme } from '@mantine/core'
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

/** An overlay with no provider of its own (a toast outlet, say): it reads the shell's theme. */
function Outlet() {
    const theme = useMantineTheme()
    return (
        <div
            data-testid="app-overlay"
            data-primary={theme.primaryColor}
            data-has-resolver={String(!!theme.variantColorResolver)}
        />
    )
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
            overlays={<Outlet />}
        />
    )
}

const unmounts: Array<() => void> = []
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
})

describe("the static demo's theme override", () => {
    it("reaches the page and the app's overlays, under the app's own tokens", async () => {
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
        // The overlay renders once, inside the shell's theme: the app's own primary color, which the override leaves as it
        // is, and the override's resolver.
        const outlets = container.querySelectorAll<HTMLElement>('[data-testid="app-overlay"]')
        expect(outlets).toHaveLength(1)
        expect(outlets[0]!.dataset['primary']).toBe(getTenantTheme().primaryColor)
        expect(outlets[0]!.dataset['hasResolver']).toBe('true')
    })
})
