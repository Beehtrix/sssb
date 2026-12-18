import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { expect } from 'vitest'
import type { CheckImpl } from './types'

/**
 * `theme-provider`: the app renders its theme through `ThemeProvider` (`@sssb/kit/components/theme-provider`), which
 * writes the text colours `getTenantTheme` derives and the stylesheet for more contrast and forced colours
 * (safeinsights/sssb#787). Mantine's own provider renders the same theme without them, so its links and outline,
 * light and subtle text fall back to Mantine's colours, below 4.5:1 for four of them. Each script module of `src` (a
 * test, a story or a declaration file aside) is read as text with its comments dropped: one that names
 * `MantineProvider` at all (an import, an alias, `createElement`, a namespace's member) fails, and so does an app none
 * of whose modules imports SSSB's.
 */

/** The script modules under `dir` that ship: not a test, a spec, a story or a declaration file. */
function shippedModules(dir: string): string[] {
    if (!existsSync(dir)) return []
    const found: string[] = []
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) {
            if (entry.name !== 'node_modules') found.push(...shippedModules(full))
        } else if (
            /\.[cm]?[jt]sx?$/.test(entry.name) &&
            !/\.(test|spec|stories)\.[cm]?[jt]sx?$/.test(entry.name) &&
            !entry.name.endsWith('.d.ts')
        ) {
            found.push(full)
        }
    }
    return found
}

/**
 * `source` without its comments, so a comment that mentions a provider counts for nothing. One pass over strings,
 * template literals and comments together, so a `//` or `/*` inside a string, or a `/*` inside a line comment, is read
 * as what it is. A regular expression literal is not told apart from a division; one holding a quote or `//` may be
 * misread.
 */
const withoutComments = (source: string): string =>
    source.replace(
        /("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)|\/\/[^\n]*|\/\*[\s\S]*?\*\//g,
        (_, literal: string | undefined) => literal ?? '',
    )

/** The modules of the app's `src` whose code (comments aside) matches `pattern`, relative to the app. */
function modulesMatching(appDir: string, pattern: RegExp): string[] {
    return shippedModules(path.join(appDir, 'src'))
        .filter((file) => pattern.test(withoutComments(readFileSync(file, 'utf8'))))
        .map((file) => path.relative(appDir, file))
}

export const themeProvider: CheckImpl = {
    tests: {
        "the app's src imports SSSB's ThemeProvider": ({ appDir }) => {
            expect(
                modulesMatching(appDir, /from\s*['"]@sssb\/kit\/components\/theme-provider['"]/),
                "no module of the app's src imports '@sssb/kit/components/theme-provider': render its ThemeProvider " +
                    'where the locale layout and the static demo render their theme',
            ).not.toEqual([])
        },
        "no module of the app's src names Mantine's provider": ({ appDir }) => {
            expect(
                modulesMatching(appDir, /\bMantineProvider\b/),
                "these name Mantine's provider, which writes none of SSSB's text colours: render ThemeProvider " +
                    "from '@sssb/kit/components/theme-provider' instead",
            ).toEqual([])
        },
    },
}
