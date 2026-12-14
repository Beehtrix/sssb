import { afterEach, describe, expect, it } from 'vitest'
import {
    DEFAULT_PACE,
    driverSpeed,
    paceOverrides,
    readSpeed,
    setDriverSpeed,
    setTourPace,
    TOUR_SPEEDS,
    tourPace,
} from './pace'

afterEach(() => {
    setTourPace()
    setDriverSpeed(1)
})

describe('the tour pace', () => {
    it('is the kit’s slower Normal until a tour says otherwise (safeinsights/sssb#621)', () => {
        expect(tourPace()).toBe(DEFAULT_PACE)
        expect(DEFAULT_PACE).toMatchObject({
            pressEarlyMs: 120,
            clickBeforeMs: 700,
            clickAfterMs: 1_100,
            typeCharMs: 40,
            cardDwellMs: 900,
            castAfterMs: 900,
            // A card and the one backdrop fade in and out over these (safeinsights/sssb#674); the light keeps its own 180.
            cardFadeInMs: 320,
            cardFadeOutMs: 240,
        })
    })

    it("maps a tour's own pace onto the table: the click's rest, the typing, and the dwell of a card and the switcher", () => {
        expect(paceOverrides(undefined)).toBeUndefined()
        expect(paceOverrides({})).toBeUndefined()
        expect(paceOverrides({ clickRestMs: 1_500, typeCharMs: 60, dwellMs: 1_200 })).toEqual({
            clickAfterMs: 1_500,
            typeCharMs: 60,
            cardDwellMs: 1_200,
            castAfterMs: 1_200,
        })
        expect(paceOverrides({ typeCharMs: 10 })).toEqual({ typeCharMs: 10 })
    })

    it('reads the viewer’s stored speed, the old Fast switch’s values included', () => {
        expect(readSpeed('slow')).toBe('slow')
        expect(readSpeed('normal')).toBe('normal')
        expect(readSpeed('fast')).toBe('fast')
        expect(readSpeed('true')).toBe('fast')
        expect(readSpeed('false')).toBe('normal')
        expect(readSpeed(null)).toBe('normal')
        expect(readSpeed('warp')).toBe('normal')
        expect(TOUR_SPEEDS).toEqual({ slow: 1.6, normal: 1, fast: 0.02 })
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
