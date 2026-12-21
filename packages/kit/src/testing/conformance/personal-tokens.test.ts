import { describe, expect, it } from 'vitest'
import { parsePersonalTokenCap } from '../../core/personal-token-cap'
import { expectCapsAgree } from './personal-tokens'

// The check's loading of an app's `config/params.ts` runs in each app's own conformance suite, which holds one.
const seam = (value: unknown) => () => parsePersonalTokenCap(value, "the identity seam's `personalTokens`")

describe('the personal-tokens check', () => {
    it('passes an app that declares neither, or both alike', () => {
        expectCapsAgree(undefined, seam(undefined))
        expectCapsAgree({}, seam(undefined))
        const cap = { maxLivePerPerson: 5, onCap: 'revoke-least-recently-used' }
        expectCapsAgree(cap, seam({ ...cap }))
    })

    it('fails a parameter the mints do not apply, and a seam the parameter does not declare', () => {
        expect(() => expectCapsAgree({ maxLivePerPerson: 5 }, seam(undefined))).toThrow(/differ/)
        expect(() => expectCapsAgree(undefined, seam({ maxLivePerPerson: 5 }))).toThrow(/differ/)
        expect(() =>
            expectCapsAgree(
                { maxLivePerPerson: 5 },
                seam({ maxLivePerPerson: 5, onCap: 'revoke-least-recently-used' }),
            ),
        ).toThrow(/differ/)
    })

    it('fails a cap SSSB does not take, on either side', () => {
        expect(() => expectCapsAgree({ maxLivePerPerson: 30 }, seam({ maxLivePerPerson: 30 }))).toThrow(
            /params\.auth\.personalTokens\.maxLivePerPerson must be a whole number from 1 to 25/,
        )
        expect(() => expectCapsAgree(undefined, seam({ onCap: 'revoke-oldest' }))).toThrow(/onCap must be one of/)
    })
})
