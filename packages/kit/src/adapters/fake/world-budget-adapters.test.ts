// @vitest-environment node
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DemoWorldFullError } from '../../ports/errors'
import { makeTestTmpDir } from '../../testing/tmp-dir'
import { setDataRoot } from './data-dir'
import { forgetDemoWorldUsage } from './world-budget'

// safeinsights/sssb#829: each fake that grows a hosted demo's world asks the bound first. A full world refuses the
// writes a person asked for (an upload, a send, an invitation) and quietly keeps no record of the ones that only
// observe (a page view, a webhook delivery's catch); no LLM request is caught on a hosted demo at all.
let previousRoot: string | undefined
let root: string
const fixtures = makeTestTmpDir('sssb-world-budget-fixtures-')
mkdirSync(path.join(fixtures, 'llm'), { recursive: true })
writeFileSync(
    path.join(fixtures, 'llm', 'fixture-dockets.json'),
    JSON.stringify({
        purpose: 'fixture-dockets',
        entries: [{ name: 'default', request: null, response: 'No docket by that name.' }],
    }),
)

beforeEach(() => {
    root = makeTestTmpDir('sssb-world-budget-adapters-')
    previousRoot = setDataRoot(root)
    forgetDemoWorldUsage()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
    setDataRoot(previousRoot)
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    forgetDemoWorldUsage()
})

/** A hosted demo whose world is already past a small bound. */
function fullDemo(): void {
    vi.stubEnv('DEMO_MODE', '1')
    vi.stubEnv('DEMO_WORLD_MAX_BYTES', '1000')
    mkdirSync(path.join(root, 'pglite'), { recursive: true })
    writeFileSync(path.join(root, 'pglite', 'base'), Buffer.alloc(2_000))
}

const files = (dir: string) => (existsSync(path.join(root, dir)) ? readdirSync(path.join(root, dir)) : [])
const bytes = (text: string) => new TextEncoder().encode(text)
const webhook = {
    deliveryId: 'delivery-1',
    endpointId: 'endpoint-1',
    url: 'https://hooks.example/x',
    headers: {},
    body: '{}',
} as const

describe('a full hosted demo', () => {
    beforeEach(fullDemo)

    it('refuses an upload, a copy, a send and an invitation, and writes nothing', async () => {
        const { fakeStorage } = await import('./storage')
        const { fakeEmail } = await import('./email')
        const { fakeSendSms } = await import('./sms')
        const { fakeAuth } = await import('./auth')
        await expect(fakeStorage.put('dockets/one.txt', bytes('hello'), 'text/plain')).rejects.toBeInstanceOf(
            DemoWorldFullError,
        )
        expect(await fakeStorage.get('dockets/one.txt')).toBeNull()

        await expect(
            fakeEmail.send({ to: 'steward@harbor.test', subject: 's', text: 't', html: '<p>t</p>' }),
        ).rejects.toBeInstanceOf(DemoWorldFullError)
        expect(files('emails')).toEqual([])

        await expect(fakeSendSms({ to: '+15550100', body: 'b' })).rejects.toBeInstanceOf(DemoWorldFullError)
        expect(files('sms')).toEqual([])

        await expect(
            fakeAuth.createInvite({
                email: 'wharf@harbor.test',
                role: 'member',
                orgSlug: 'depot',
                acceptPageUrl: 'http://localhost:3000/en/accept-invite',
            } as Parameters<typeof fakeAuth.createInvite>[0]),
        ).rejects.toBeInstanceOf(DemoWorldFullError)
    })

    it('refuses a copy whose bytes would not fit', async () => {
        const { fakeStorage } = await import('./storage')
        vi.stubEnv('DEMO_MODE', undefined)
        await fakeStorage.put('dockets/source.txt', bytes('hello'), 'text/plain')
        fullDemo()
        forgetDemoWorldUsage()
        await expect(fakeStorage.copy('dockets/source.txt', 'dockets/copy.txt')).rejects.toBeInstanceOf(
            DemoWorldFullError,
        )
        expect(await fakeStorage.get('dockets/copy.txt')).toBeNull()
    })

    it('keeps no page view and no webhook catch, and fails neither', async () => {
        const { fakeAnalytics } = await import('./analytics')
        const { fakeDispatchWebhook, readCaughtWebhook } = await import('./webhooks')
        await expect(fakeAnalytics.capture('page_view', { path: '/en' }, 'person-1')).resolves.toBeUndefined()
        expect(files('analytics').filter((name) => name.startsWith('events'))).toEqual([])
        expect(fakeDispatchWebhook(webhook)).toMatchObject({ delivered: true })
        expect(readCaughtWebhook('delivery-1')).toBeNull()
    })
})

describe('a hosted demo with room', () => {
    beforeEach(() => {
        vi.stubEnv('DEMO_MODE', '1')
        vi.stubEnv('DEMO_WORLD_MAX_BYTES', '1000000')
    })

    it('writes as before, but catches no LLM request: the LLM tab is not served there', async () => {
        const { fakeStorage } = await import('./storage')
        const { createFakeLlm, listRecentLlmRequests } = await import('./llm')
        await fakeStorage.put('dockets/one.txt', bytes('hello'), 'text/plain')
        expect(await fakeStorage.get('dockets/one.txt')).not.toBeNull()

        const llm = createFakeLlm({ fixturesDir: fixtures })
        const answer = await llm.complete({ purpose: 'fixture-dockets', messages: [{ role: 'user', content: 'Hi' }] })
        expect(answer).toMatchObject({ text: 'No docket by that name.' })
        expect(listRecentLlmRequests(20)).toEqual([])
    })
})

describe('anywhere but a hosted demo', () => {
    it('writes however big the world is, and catches every LLM request', async () => {
        vi.stubEnv('DEMO_MODE', undefined)
        vi.stubEnv('DEMO_WORLD_MAX_BYTES', '10')
        mkdirSync(path.join(root, 'pglite'), { recursive: true })
        writeFileSync(path.join(root, 'pglite', 'base'), Buffer.alloc(2_000))
        const { fakeStorage } = await import('./storage')
        const { fakeEmail } = await import('./email')
        const { createFakeLlm, listRecentLlmRequests } = await import('./llm')
        await fakeStorage.put('dockets/one.txt', bytes('hello'), 'text/plain')
        await fakeEmail.send({ to: 'steward@harbor.test', subject: 's', text: 't', html: '<p>t</p>' })
        expect(files('emails')).toHaveLength(1)
        await createFakeLlm({ fixturesDir: fixtures }).complete({
            purpose: 'fixture-dockets',
            messages: [{ role: 'user', content: 'Hi' }],
        })
        expect(listRecentLlmRequests(20)).toHaveLength(1)
    })
})
