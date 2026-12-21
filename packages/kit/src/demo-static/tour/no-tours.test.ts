import { afterEach, describe, expect, it, vi } from 'vitest'

/**
 * The stand-in `staticDemoConfig({ tours: false })` builds in place of the tour engine (safeinsights/sssb#656): the
 * handle of an app with no tours, and a loud failure for an app that registers one while the option is still set.
 */
const registered: { tours: unknown[] } = { tours: [] }
vi.mock('@sssb/app-config/tours', () => ({
    get tours() {
        return registered.tours
    },
}))

const standIn = await import('./no-tours')
const { useTours, reloadEndedATour } = standIn

afterEach(() => {
    registered.tours = []
})

describe('no-tours', () => {
    it('hands the shell the handle of an app with no tours: no tab, no overlay, no focus', () => {
        expect(useTours({ worldSurvivesReload: false })).toEqual({
            tab: undefined,
            overlay: null,
            focus: undefined,
            expandRequest: 0,
        })
    })

    it('hands the same handle on every render, so nothing downstream re-renders for it', () => {
        expect(useTours()).toBe(useTours())
    })

    it('throws, naming the option to remove, when the app registers a tour', () => {
        registered.tours = [{ id: 'first' }]
        expect(() => useTours()).toThrow('staticDemoConfig({ tours: false })')
        expect(() => useTours()).toThrow('1 tour')
    })

    it('answers that no reload ended a tour, a tour-less demo having none', () => {
        expect(reloadEndedATour()).toBe(false)
    })

    it('stands in for every value the shell imports from the engine', async () => {
        const { readFileSync } = await import('node:fs')
        const path = await import('node:path')
        const shell = readFileSync(path.join(import.meta.dirname, '..', 'shell.tsx'), 'utf8')
        const named = /import \{([^}]*)\} from '\.\/tour\/use-tours'/.exec(shell)?.[1] ?? ''
        const values = named
            .split(',')
            .map((name) => name.trim())
            .filter((name) => name !== '' && !name.startsWith('type '))
        expect(values.length).toBeGreaterThan(0)
        for (const name of values) expect(standIn, name).toHaveProperty(name)
    })
})
