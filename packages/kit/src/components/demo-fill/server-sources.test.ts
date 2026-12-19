import { afterEach, describe, expect, it, vi } from 'vitest'
import { serverDemoFillSources } from './server-sources'

/** The server host's sources ask the Simulator's `second-factor/code` for the kind, and for a person only when named. */
describe('serverDemoFillSources', () => {
    afterEach(() => vi.unstubAllGlobals())

    function stubFetch(answer: () => Response) {
        const fetch = vi.fn<(url: string) => Promise<Response>>(async () => answer())
        vi.stubGlobal('fetch', fetch)
        return fetch
    }

    it("asks for the session's own unless the secret names a person, and for each kind by its own name", async () => {
        const fetch = stubFetch(() => Response.json({ code: '123456' }))
        const sources = serverDemoFillSources('/api/simulator')
        expect(await sources['authenticator-code']!({ kind: 'authenticator-code' })).toBe('123456')
        await sources['authenticator-code']!({ kind: 'authenticator-code', person: 'ana' })
        await sources['backup-code']!({ kind: 'backup-code' })
        await sources['setup-code']!({ kind: 'setup-code' })
        expect(fetch.mock.calls.map(([url]) => url)).toEqual([
            '/api/simulator/second-factor/code?kind=authenticator',
            '/api/simulator/second-factor/code?kind=authenticator&person=person%3Aana',
            '/api/simulator/second-factor/code?kind=backup',
            '/api/simulator/second-factor/code?kind=setup',
        ])
    })

    it('answers nothing for a refusal, a body without a code, and no password source at all', async () => {
        stubFetch(() => new Response(null, { status: 404 }))
        const sources = serverDemoFillSources()
        expect(await sources['backup-code']!({ kind: 'backup-code' })).toBeNull()
        stubFetch(() => Response.json({ code: null }))
        expect(await sources['backup-code']!({ kind: 'backup-code' })).toBeNull()
        stubFetch(() => new Response('not json'))
        expect(await sources['backup-code']!({ kind: 'backup-code' })).toBeNull()
        expect(sources.password).toBeUndefined()
    })
})
