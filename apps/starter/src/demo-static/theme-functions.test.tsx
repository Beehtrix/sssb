import { Button, type MantineThemeOverride, useMantineTheme } from '@mantine/core'
import { loadAppMessages } from '@sssb/app-config/messages'
import { ThemeProvider } from '@sssb/kit/components/theme-provider'
import { mergeMessages } from '@sssb/kit/i18n/messages'
import enFramework from '@sssb/kit/i18n/messages/en.json'
import { DemoShell } from '@sssb/kit/demo-static/shell'
import { useDemoWorld } from '@sssb/kit/demo-static/world'
import { getTenantTheme } from '@sssb/kit/theme'
import { NextIntlClientProvider } from 'next-intl'
import { act, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

/**
 * The parts of a theme that are functions or class maps (a variant colour resolver, a component's `vars` function, its
 * `classNames`) go in the identity seam's `themeFunctions`, which the seam's plain-data `themeOverride` cannot carry.
 * SSSB's `ThemeProvider` merges them where it renders: around the server's pages, and inside the static demo's shell.
 * Here this app's seam is given some, against its own world and tokens, which they leave as they are.
 */
const FUNCTIONS: MantineThemeOverride = {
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
vi.mock('@sssb/app-config/identity', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    // Read when SSSB's provider asks for it, after this module has defined it.
    get themeFunctions() {
        return FUNCTIONS
    },
}))

/** An overlay with no provider of its own (a toast outlet, say): it reads the theme it renders in. */
function Outlet() {
    const theme = useMantineTheme()
    return <div data-testid="app-overlay" data-primary={theme.primaryColor} />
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
            overlays={<Outlet />}
        />
    )
}

const unmounts: Array<() => void> = []
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
})

async function mount(node: ReactNode): Promise<HTMLElement> {
    const messages = mergeMessages(enFramework, await loadAppMessages('en'))
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    await act(async () => {
        root.render(
            <NextIntlClientProvider locale="en" messages={messages}>
                {node}
            </NextIntlClientProvider>,
        )
    })
    unmounts.push(() => {
        root.unmount()
        container.remove()
    })
    return container
}

function expectFunctionsApplied(container: HTMLElement) {
    const button = container.querySelector<HTMLElement>('[data-testid="brand-button"]')!
    expect(button.style.getPropertyValue('--button-bg')).toBe('rgb(10, 20, 30)')
    expect(button.style.getPropertyValue('--button-height')).toBe('44px')
    expect(button.classList.contains('app-button')).toBe(true)
}

describe("the theme's functions", () => {
    it('apply around a page as the server layout renders it, from the plain-data theme it hands the provider', async () => {
        const container = await mount(
            <ThemeProvider theme={getTenantTheme()}>
                <Button variant="brand" data-testid="brand-button" />
            </ThemeProvider>,
        )
        expectFunctionsApplied(container)
    })

    it("apply in the static demo, with the app's overlay in the shell's theme, under the app's own tokens", async () => {
        const container = await mount(<Demo />)
        expectFunctionsApplied(container)
        const outlets = container.querySelectorAll<HTMLElement>('[data-testid="app-overlay"]')
        expect(outlets).toHaveLength(1)
        expect(outlets[0]!.dataset['primary']).toBe(getTenantTheme().primaryColor)
    })
})
