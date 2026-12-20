import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_PERSONAL_TOKEN_CAP, PERSONAL_TOKENS_MAX_LIVE, parsePersonalTokenCap } from './personal-token-cap'
import { declaredPersonalTokenCap } from './personal-token-cap-seam'

const seam = vi.hoisted(() => ({ value: undefined as unknown }))
vi.mock('@sssb/app-config/identity', () => ({
    get personalTokens() {
        return seam.value
    },
}))

const where = 'the test'

describe("a deployment's cap on live personal tokens", () => {
    it("is SSSB's own, refused past it, when nothing is declared", () => {
        expect(parsePersonalTokenCap(undefined, where)).toEqual({ maxLive: PERSONAL_TOKENS_MAX_LIVE, onCap: 'refuse' })
        expect(parsePersonalTokenCap({}, where)).toEqual(DEFAULT_PERSONAL_TOKEN_CAP)
        expect(parsePersonalTokenCap({ maxLivePerPerson: undefined, onCap: undefined }, where)).toEqual(
            DEFAULT_PERSONAL_TOKEN_CAP,
        )
    })

    it('reads a lower cap and either policy', () => {
        expect(parsePersonalTokenCap({ maxLivePerPerson: 5, onCap: 'revoke-least-recently-used' }, where)).toEqual({
            maxLive: 5,
            onCap: 'revoke-least-recently-used',
        })
        expect(parsePersonalTokenCap({ maxLivePerPerson: 1 }, where)).toEqual({ maxLive: 1, onCap: 'refuse' })
        expect(parsePersonalTokenCap({ maxLivePerPerson: 25 }, where).maxLive).toBe(25)
    })

    it('refuses what it cannot take, naming where it was declared', () => {
        for (const bad of [null, 5, 'five', []]) {
            expect(() => parsePersonalTokenCap(bad, where)).toThrow(/the test must be an object/)
        }
        expect(() => parsePersonalTokenCap({ max: 5 }, where)).toThrow(/names "max"/)
        for (const max of [0, 26, 2.5, '5', Number.NaN, null]) {
            expect(() => parsePersonalTokenCap({ maxLivePerPerson: max }, where)).toThrow(
                /the test\.maxLivePerPerson must be a whole number from 1 to 25/,
            )
        }
        expect(() => parsePersonalTokenCap({ onCap: null }, where)).toThrow(/the test\.onCap must be one of/)
        expect(() => parsePersonalTokenCap({ onCap: 'revoke-oldest' }, where)).toThrow(
            /the test\.onCap must be one of refuse, revoke-least-recently-used/,
        )
    })

    it("is read from the identity seam's personalTokens", () => {
        seam.value = { maxLivePerPerson: 3, onCap: 'revoke-least-recently-used' }
        expect(declaredPersonalTokenCap()).toEqual({ maxLive: 3, onCap: 'revoke-least-recently-used' })
        seam.value = { maxLivePerPerson: 30 }
        expect(() => declaredPersonalTokenCap()).toThrow(/identity seam's `personalTokens`/)
        seam.value = undefined
        expect(declaredPersonalTokenCap()).toEqual(DEFAULT_PERSONAL_TOKEN_CAP)
    })
})
