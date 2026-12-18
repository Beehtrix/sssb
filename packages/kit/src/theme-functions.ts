import type { MantineThemeOverride } from '@mantine/core'
import { seamThemeFunctions } from './seam-theme-tokens'

/**
 * The parts of an app's theme that are functions or class maps (safeinsights/sssb#945): the identity seam's optional
 * `themeFunctions` export, a Mantine theme override holding a `variantColorResolver`, a component's `vars` or `styles`
 * function, `classNames`. They cannot cross from a server layout to a client provider as the rest of the theme does, so
 * SSSB's `ThemeProvider`, a client component on both hosts, merges them over the theme it is handed. Kept apart from
 * `./theme.ts`, which reads the seed, so the provider does not put the seed in the browser's bundle.
 */

/** `theme` with the seam's `themeFunctions` merged over it; `theme` itself when the app exports none. */
export function withThemeFunctions(theme: MantineThemeOverride): MantineThemeOverride {
    const functions = seamThemeFunctions()
    return functions === undefined ? theme : mergeThemeOverride(theme, functions as MantineThemeOverride)
}

/**
 * `override` merged over `base` as Mantine merges theme overrides: plain objects key by key, anything else (an array, a
 * palette, a string, a function) replaced, but for a component's `styles` function over a `styles` object. Written here
 * because Mantine's own `mergeThemeOverrides` is a client module (`"use client"`), which a server layout, where
 * `getTenantTheme` runs, cannot call.
 */
export function mergeThemeOverride(base: MantineThemeOverride, override: MantineThemeOverride): MantineThemeOverride {
    const isPlain = (value: unknown): value is Record<string, unknown> =>
        typeof value === 'object' && value !== null && !Array.isArray(value)
    const merge = (into: Record<string, unknown>, from: Record<string, unknown>): Record<string, unknown> => {
        const out: Record<string, unknown> = { ...into }
        for (const [key, value] of Object.entries(from)) {
            const base = out[key]
            if (isPlain(value) && isPlain(base)) out[key] = merge(base, value)
            // A component's `styles` function over SSSB's `styles` object (the options' contrast fix in `./theme.ts`)
            // keeps SSSB's: what the function answers is merged over it, part by part, on every render.
            else if (key === 'styles' && typeof value === 'function' && isPlain(base)) {
                const styles = value as (...args: unknown[]) => unknown
                out[key] = (...args: unknown[]) => {
                    const own = styles(...args)
                    return isPlain(own) ? merge(base, own) : base
                }
            } else out[key] = value
        }
        return out
    }
    return merge(base as Record<string, unknown>, override as Record<string, unknown>) as MantineThemeOverride
}
