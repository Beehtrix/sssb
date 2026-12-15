import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// `getTenantTheme` runs in the app's locale layout, a server component, so what it calls from Mantine must not be a
// client module: a server calling an export of a `"use client"` module gets a client reference, and every page fails
// ("Attempted to call mergeThemeOverrides() from the server"). Unit tests run it as plain code and cannot see that, so
// this reads each value the server-side theme modules import from `@mantine/core` back to the module Mantine's index
// takes it from.

const SERVER_MODULES = ['theme.ts', 'theme-text.ts', 'seam-theme-tokens.ts']

/** The values (not types) `source` imports from `@mantine/core`. */
function mantineValueImports(source: string): string[] {
    const names: string[] = []
    for (const [, clause] of source.matchAll(/import\s*\{([^}]*)\}\s*from\s*'@mantine\/core'/g)) {
        for (const part of clause!.split(',')) {
            const name = part.trim()
            if (name !== '' && !name.startsWith('type ')) names.push(name.split(/\s+as\s+/)[0]!)
        }
    }
    return names
}

describe('the theme modules a server layout runs', () => {
    it('call nothing from a Mantine client module', () => {
        const root = path.dirname(createRequire(import.meta.url).resolve('@mantine/core/styles.css'))
        const index = readFileSync(path.join(root, 'esm/index.mjs'), 'utf8')
        const clientOnly: string[] = []
        let checked = 0
        for (const file of SERVER_MODULES) {
            for (const name of mantineValueImports(readFileSync(path.join(import.meta.dirname, file), 'utf8'))) {
                const from = [...index.matchAll(/^import \{([^}]*)\} from "(\.\/[^"]+)";$/gm)].find(([, names]) =>
                    names!.split(',').some(
                        (listed) =>
                            listed
                                .trim()
                                .split(/\s+as\s+/)
                                .pop() === name,
                    ),
                )?.[2]
                expect(from, `${file}: ${name} is not one of Mantine's index imports`).toBeDefined()
                checked += 1
                const first = readFileSync(path.join(root, 'esm', from!), 'utf8').split('\n', 1)[0]!
                if (first.includes('use client')) clientOnly.push(`${file}: ${name} (${from})`)
            }
        }
        expect(checked).toBeGreaterThan(3)
        expect(clientOnly).toEqual([])
    })
})
