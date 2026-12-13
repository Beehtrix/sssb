import { describe, expect, test } from 'vitest'
import { presentedCredential } from './credential'

const HEADER = 'x-fixture-credential'
const presented = (headers: Record<string, string>) =>
    presentedCredential(new Request('http://localhost/x', { headers }), HEADER)

describe('presentedCredential', () => {
    test('is the own header when it is sent, even empty, whatever Authorization says', () => {
        expect(presented({ [HEADER]: 'own', authorization: 'Bearer other' })).toBe('own')
        expect(presented({ [HEADER]: '', authorization: 'Bearer other' })).toBe('')
    })

    test('is else the Bearer credential, in any letter case of the scheme', () => {
        for (const scheme of ['Bearer', 'bearer', 'BEARER']) {
            expect(presented({ authorization: `${scheme} a.B.c` })).toBe('a.B.c')
        }
    })

    test('is null for another scheme, or none', () => {
        for (const authorization of ['Basic zzz', 'Bearer', 'Bearertoken', 'AWS4-HMAC-SHA256 Credential=x']) {
            expect(presented({ authorization }), authorization).toBeNull()
        }
        expect(presented({})).toBeNull()
    })
})
