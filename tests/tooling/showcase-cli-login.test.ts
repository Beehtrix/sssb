import { describe, expect, it } from 'vitest'
import { withoutTrailingSlashes } from '../../apps/showcase/scripts/cli-login'

/**
 * The showcase's reference command-line login client (`apps/showcase/scripts/cli-login.ts`), which an app copies into
 * its CLI: the origin it is given is trimmed of its trailing slashes in time linear in its length.
 */
describe('the reference CLI login client', () => {
    it('trims the slashes an origin ends with, and only those', () => {
        expect(withoutTrailingSlashes('https://app.example.org///')).toBe('https://app.example.org')
        expect(withoutTrailingSlashes('http://localhost:3000')).toBe('http://localhost:3000')
        expect(withoutTrailingSlashes('///')).toBe('')
        expect(withoutTrailingSlashes('')).toBe('')
    })

    it('takes linear time on a long run of slashes, ending the text or not', () => {
        const run = '/'.repeat(200_000)
        const started = performance.now()
        expect(withoutTrailingSlashes(`http://localhost${run}x`)).toBe(`http://localhost${run}x`)
        expect(withoutTrailingSlashes(`http://localhost${run}`)).toBe('http://localhost')
        // The pattern it replaces took 57 s here; one pass over 400,000 characters takes milliseconds. Generous, for a
        // loaded runner.
        expect(performance.now() - started).toBeLessThan(2_000)
    })
})
