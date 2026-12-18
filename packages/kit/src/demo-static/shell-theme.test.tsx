import { loadAppMessages } from '@sssb/app-config/messages'
import { NextIntlClientProvider } from 'next-intl'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { Button, useMantineTheme, type MantineThemeOverride } from '@mantine/core'
import { afterEach, describe, expect, it } from 'vitest'
import enFramework from '../i18n/messages/en.json'
import { mergeMessages } from '../i18n/messages'
import type { DemoShellProps } from './shell'
import type { DemoWorldOptions } from './contracts'
import { DemoShell } from './shell'
import { useDemoWorld } from './world'

/**
 * The static demo's theme is the shell's (safeinsights/sssb#105): the signed-in person's tenant's, as the server's
 * locale layout renders it, the deployment's while nobody is signed in or while the session owes a second factor, and
 * with the app's own provider props passed through. The fixture's harbor is teal and lakeside grape; with no deployment
 * tokens the deployment's theme is the first tenant's, harbor's.
 */

type World = ReturnType<typeof useDemoWorld>

const unmounts: Array<() => void> = []
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
    window.location.hash = ''
})

const settle = async () => {
    for (let i = 0; i < 3; i++) await act(async () => void (await Promise.resolve()))
}
const run = async (change: () => unknown) => {
    await act(async () => void (await change()))
    await settle()
}

async function mount(
    options: DemoWorldOptions = {},
    themeProvider?: DemoShellProps['themeProvider'],
    extra: Partial<Pick<DemoShellProps, 'themeOverride' | 'overlays' | 'welcome' | 'dashboard'>> = {},
) {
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
                nav={<span />}
                dashboard={() => <p data-testid="dashboard" />}
                extraTabs={[]}
                appName="Fixture"
                {...(themeProvider ? { themeProvider } : {})}
                {...extra}
            />
        )
    }
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    // No provider of the test's own: the shell renders the only one.
    await act(async () => {
        root.render(
            <NextIntlClientProvider locale="en" messages={messages}>
                <Harness />
            </NextIntlClientProvider>,
        )
    })
    unmounts.push(() => {
        root.unmount()
        container.remove()
    })
    return world
}

/** The primary color the page's Mantine variables name, from the style the provider writes. */
function primaryColor(): string | undefined {
    const css = [...document.querySelectorAll('style')].map((style) => style.textContent ?? '').join('\n')
    return /--mantine-primary-color-filled:\s*var\(--mantine-color-([a-z]+)-/.exec(css)?.[1]
}

describe("the static demo's theme", () => {
    it("is the signed-in person's tenant's, and the deployment's while nobody is", async () => {
        const world = await mount()
        expect(primaryColor()).toBe('teal')
        await run(() => world.current.signIn('fixture-limited'))
        expect(primaryColor()).toBe('grape')
        await run(() => world.current.signIn('fixture-lead'))
        expect(primaryColor()).toBe('teal')
    })

    it("is the deployment's while the session owes a second factor, as the server's layout has no user then", async () => {
        const world = await mount({ secondFactor: 'all' })
        await run(() => world.current.signIn('fixture-limited'))
        expect(world.current.pendingSecondFactor).toBe(true)
        expect(primaryColor()).toBe('teal')
    })

    it("passes the app's own provider props, its CSS variables resolver among them", async () => {
        await mount(
            {},
            { cssVariablesResolver: () => ({ variables: { '--fixture-own': 'docket' }, light: {}, dark: {} }) },
        )
        const css = [...document.querySelectorAll('style')].map((style) => style.textContent ?? '').join('\n')
        expect(css).toContain('--fixture-own: docket')
    })
})

/**
 * An app's own theme parts that the identity seam's `themeOverride`, plain data, cannot carry (safeinsights/sssb#946):
 * a variant colour resolver, a component's `vars` function and a class map, handed to the shell as `themeOverride`.
 */
const APP_OVERRIDE: MantineThemeOverride = {
    variantColorResolver: (input) =>
        input.variant === 'docket'
            ? { background: 'rgb(1, 2, 3)', hover: 'rgb(4, 5, 6)', color: 'rgb(255, 255, 255)', border: 'none' }
            : { background: 'black', hover: 'black', color: 'white', border: 'none' },
    components: {
        Button: Button.extend({
            vars: (_theme, props) => ({ root: { '--button-height': props.size === 'wharf' ? '77px' : '33px' } }),
            classNames: { root: 'fixture-docket-button' },
        }),
    },
}

const welcomeButton = <Button variant="docket" size="wharf" data-testid="docket-button" />

function OverlayProbe() {
    // Reads the provider's theme: it is the shell's only if the node renders inside the shell's provider.
    const theme = useMantineTheme()
    return <div data-testid="app-overlay" data-primary={theme.primaryColor} />
}

describe("the static demo's theme with the app's own override", () => {
    it('applies its variant resolver, a vars function and a class map', async () => {
        await mount({}, undefined, { themeOverride: APP_OVERRIDE, welcome: welcomeButton })
        const button = document.querySelector<HTMLElement>('[data-testid="docket-button"]')!
        expect(button.style.getPropertyValue('--button-bg')).toBe('rgb(1, 2, 3)')
        expect(button.style.getPropertyValue('--button-height')).toBe('77px')
        expect(button.className).toContain('fixture-docket-button')
    })

    it("keeps the tenant's tokens under it", async () => {
        const world = await mount({}, undefined, { themeOverride: APP_OVERRIDE, welcome: welcomeButton })
        expect(primaryColor()).toBe('teal')
        await run(() => world.current.signIn('fixture-limited'))
        expect(primaryColor()).toBe('grape')
    })
})

describe("the shell's overlays", () => {
    it("render inside the shell's provider, signed out and signed in", async () => {
        const world = await mount({}, undefined, { overlays: <OverlayProbe /> })
        const probe = () => document.querySelectorAll<HTMLElement>('[data-testid="app-overlay"]')
        expect(probe()).toHaveLength(1)
        expect(probe()[0]!.dataset['primary']).toBe('teal')
        await run(() => world.current.signIn('fixture-limited'))
        expect(probe()).toHaveLength(1)
        expect(probe()[0]!.dataset['primary']).toBe('grape')
    })
})

describe('getTenantTheme with an override whose component styles are a function', () => {
    it("keeps SSSB's option contrast under it, and the function's own parts", async () => {
        const { getTenantTheme } = await import('../theme')
        const theme = getTenantTheme(undefined, {
            override: { components: { Select: { styles: () => ({ input: { borderWidth: 3 } }) } } },
        })
        const styles = (theme.components?.['Select'] as { styles: (...args: unknown[]) => Record<string, unknown> })
            .styles
        const resolved = styles(theme, {}, {})
        expect(resolved['input']).toEqual({ borderWidth: 3 })
        expect(resolved['option']).toEqual({ '--mantine-color-white': 'var(--mantine-primary-color-contrast)' })
    })
})
