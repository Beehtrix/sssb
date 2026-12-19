import { describe, expect, it, vi } from 'vitest'
import {
    checkClerkReverification,
    frontendApiOf,
    REVERIFICATION_OFF,
    reverificationIn,
    type ReverificationCheckDeps,
} from './clerk-reverification'

const key = (host: string, kind: 'test' | 'live' = 'live') =>
    `pk_${kind}_${Buffer.from(`${host}$`, 'utf8').toString('base64')}`

function deps(answer: () => Promise<Response>, overrides: Partial<ReverificationCheckDeps> = {}) {
    const fetch = vi.fn<typeof globalThis.fetch>(answer)
    const error = vi.fn<(message: string) => void>()
    const warn = vi.fn<(message: string) => void>()
    return {
        fetch,
        error,
        warn,
        deps: { publishableKey: key('clerk.example.org'), production: true, fetch, error, warn, ...overrides },
    }
}

describe('frontendApiOf', () => {
    it('reads the host a publishable key names, development or production', () => {
        expect(frontendApiOf(key('clerk.example.org'))).toBe('clerk.example.org')
        expect(frontendApiOf(key('fine-fox-12.clerk.accounts.dev', 'test'))).toBe('fine-fox-12.clerk.accounts.dev')
    })

    it('answers null for anything else', () => {
        expect(frontendApiOf(undefined)).toBeNull()
        expect(frontendApiOf('sk_live_abc')).toBeNull()
        expect(frontendApiOf(`pk_live_${Buffer.from('clerk.example.org').toString('base64')}`)).toBeNull()
        expect(frontendApiOf(key('evil.example/path'))).toBeNull()
    })
})

describe('reverificationIn', () => {
    it('is on only for exactly true', () => {
        expect(reverificationIn({ auth_config: { reverification: true } })).toBe('on')
        expect(reverificationIn({ auth_config: { reverification: false } })).toBe('off')
        expect(reverificationIn({ auth_config: { reverification: 'true' } })).toBe('off')
        expect(reverificationIn({ auth_config: {} })).toBe('off')
        expect(reverificationIn({})).toBe('unreadable')
        expect(reverificationIn(null)).toBe('unreadable')
    })
})

describe('checkClerkReverification', () => {
    it("reads the instance's environment from the host the key names, and says nothing when it is on", async () => {
        const {
            fetch,
            error,
            warn,
            deps: d,
        } = deps(async () => Response.json({ auth_config: { reverification: true } }))
        expect(await checkClerkReverification(d)).toBe('on')
        expect(fetch.mock.calls[0]?.[0]).toBe('https://clerk.example.org/v1/environment')
        expect(error).not.toHaveBeenCalled()
        expect(warn).not.toHaveBeenCalled()
    })

    it('logs the error an operator alerts on when it is off', async () => {
        const { error, deps: d } = deps(async () => Response.json({ auth_config: { reverification: false } }))
        expect(await checkClerkReverification(d)).toBe('off')
        expect(error).toHaveBeenCalledWith(REVERIFICATION_OFF)
    })

    it('warns in production when it cannot tell, and never throws', async () => {
        const failing = deps(async () => {
            throw new TypeError('fetch failed')
        })
        expect(await checkClerkReverification(failing.deps)).toBe('unknown')
        expect(failing.warn).toHaveBeenCalledTimes(1)
        expect(failing.error).not.toHaveBeenCalled()

        const refused = deps(async () => new Response('no', { status: 401 }))
        expect(await checkClerkReverification(refused.deps)).toBe('unknown')
        expect(refused.warn.mock.calls[0]?.[0]).toContain('HTTP 401')

        const garbled = deps(async () => new Response('not json'))
        expect(await checkClerkReverification(garbled.deps)).toBe('unknown')
    })

    it('stays quiet outside production when it cannot tell (a development instance wants its browser token)', async () => {
        const { warn, error, deps: d } = deps(async () => new Response('no', { status: 401 }), { production: false })
        expect(await checkClerkReverification(d)).toBe('unknown')
        expect(warn).not.toHaveBeenCalled()
        expect(error).not.toHaveBeenCalled()
    })

    it('makes no call without a publishable key it can read', async () => {
        const { fetch, warn, deps: d } = deps(async () => Response.json({}), { publishableKey: undefined })
        expect(await checkClerkReverification(d)).toBe('unknown')
        expect(fetch).not.toHaveBeenCalled()
        expect(warn).toHaveBeenCalledTimes(1)
    })
})
