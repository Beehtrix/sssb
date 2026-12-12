import { describe, expect, it, vi } from 'vitest'
import { currentTourStarter, registerTourStarter, subscribeTourStarter } from './start-registry'
import { startTour } from './start-tour'

describe('the tour start registry (safeinsights/sssb#620)', () => {
    it('sends a start to the latest engine to register or take the driver back, and to none once all are gone', () => {
        const first = { ids: ['a'], start: vi.fn() }
        const second = { ids: ['a', 'b'], start: vi.fn() }
        const heard = vi.fn()
        const unsubscribe = subscribeTourStarter(heard)

        const offFirst = registerTourStarter(first)
        const offSecond = registerTourStarter(second)
        expect(currentTourStarter()).toBe(second)
        expect(startTour('b')).toBe(true)
        expect(second.start).toHaveBeenCalledExactlyOnceWith('b')

        // The first engine takes the driver back: starts go to it, and it knows no tour "b".
        registerTourStarter(first)
        expect(currentTourStarter()).toBe(first)
        expect(startTour('b')).toBe(false)
        expect(startTour('a')).toBe(true)
        expect(first.start).toHaveBeenCalledExactlyOnceWith('a')
        // Registering the one already last changes nothing, and says nothing.
        const changes = heard.mock.calls.length
        registerTourStarter(first)
        expect(heard).toHaveBeenCalledTimes(changes)

        offFirst()
        expect(currentTourStarter()).toBe(second)
        offSecond()
        expect(currentTourStarter()).toBeNull()
        expect(startTour('a')).toBe(false)
        offSecond()
        unsubscribe()
    })
})
