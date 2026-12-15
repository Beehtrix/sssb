import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { expect } from 'vitest'
import type { CheckImpl } from './types'

/**
 * `theme-provider`: the app renders its theme through `ThemeProvider` (`@sssb/kit/components/theme-provider`), which
 * writes the text colours `getTenantTheme` derives and the stylesheet for more contrast and forced colours
 * (safeinsights/sssb#787). Mantine's own provider renders the same theme without them, so its links and outline,
 * light and subtle text fall back to Mantine's colours, below 4.5:1 for four of them. A module is read as text: one
 * that renders `<MantineProvider` (a test or a story aside) fails, wherever it sits under `src`.
 */

/** The `.tsx` and `.jsx` modules under `dir` that ship: not a test, a spec or a story. */
export function shippedComponentModules(dir: string): string[] {
    if (!existsSync(dir)) return []
    const found: string[] = []
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) {
            if (entry.name !== 'node_modules') found.push(...shippedComponentModules(full))
        } else if (/\.[jt]sx$/.test(entry.name) && !/\.(test|spec|stories)\.[jt]sx$/.test(entry.name)) {
            found.push(full)
        }
    }
    return found
}

/** The modules of the app's `src` that render `tag`, relative to the app. */
export function modulesRendering(appDir: string, tag: 'ThemeProvider' | 'MantineProvider'): string[] {
    const opening = new RegExp(`<${tag}[\\s>/]`)
    return shippedComponentModules(path.join(appDir, 'src'))
        .filter((file) => opening.test(readFileSync(file, 'utf8')))
        .map((file) => path.relative(appDir, file))
}

export const themeProvider: CheckImpl = {
    tests: {
        "the app's src renders SSSB's ThemeProvider": ({ appDir }) => {
            expect(
                modulesRendering(appDir, 'ThemeProvider'),
                "no module of the app's src renders ThemeProvider from '@sssb/kit/components/theme-provider': render it " +
                    'where the locale layout and the static demo render their theme',
            ).not.toEqual([])
        },
        "no module of the app's src renders Mantine's provider in its place": ({ appDir }) => {
            expect(
                modulesRendering(appDir, 'MantineProvider'),
                "these render Mantine's provider, which writes none of SSSB's text colours: render ThemeProvider " +
                    "from '@sssb/kit/components/theme-provider' instead",
            ).toEqual([])
        },
    },
}
