import { afterEach, describe, expect, it } from 'vitest'
import { DEFAULT_PACE, driverSpeed, setDriverSpeed, setTourPace, tourPace } from './pace'

afterEach(() => {
    setTourPace()
    setDriverSpeed(1)
})

describe('the tour pace', () => {
    it('is the driver’s own waits until a tour says otherwise', () => {
        expect(tourPace()).toBe(DEFAULT_PACE)
        expect(DEFAULT_PACE).toMatchObject({ clickBeforeMs: 500, clickAfterMs: 720, typeCharMs: 26, cardDwellMs: 600 })
    })

    it('lays overrides over the defaults, and clears them with no argument', () => {
        setTourPace({ typeCharMs: 90 })
        expect(tourPace().typeCharMs).toBe(90)
        expect(tourPace().clickBeforeMs).toBe(DEFAULT_PACE.clickBeforeMs)
        setTourPace()
        expect(tourPace()).toBe(DEFAULT_PACE)
    })

    it('keeps the speed scale apart from the table', () => {
        setDriverSpeed(0.02)
        expect(driverSpeed()).toBe(0.02)
        expect(tourPace()).toBe(DEFAULT_PACE)
    })

    it('has a settle cap in real milliseconds', () => {
        expect(DEFAULT_PACE.scrollSettle).toBeGreaterThan(0)
    })
})
