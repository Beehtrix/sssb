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

const { useTours } = await import('./no-tours')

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
})
