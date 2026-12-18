import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { makeTestTmpDir } from '../../testing/tmp-dir'
import type { LlmToolDef } from '../../ports/llm'

// What the Simulator's LLM tab reads from the fake adapter (safeinsights/sssb#116): which entry answered each caught
// request, every fixture file, the newest calls, and the re-record command. Its own data directory and fixture
// directory, written here, in the fixture's own vocabulary.
const data = makeTestTmpDir('fake-llm-answers-data-')
const fixtures = makeTestTmpDir('fake-llm-answers-fixtures-')
beforeAll(() => {
    process.env['APP_DATA_DIR'] = data
})
afterAll(() => {
    delete process.env['APP_DATA_DIR']
})

const user = (content: string) => ({ role: 'user' as const, content })
const lookupDepot: LlmToolDef = {
    name: 'lookup_depot',
    description: 'Find a depot by slug',
    inputSchema: { type: 'object', properties: { slug: { type: 'string' } }, required: ['slug'] },
}
const depotTurns = [
    {
        role: 'assistant' as const,
        content: [{ type: 'tool_use' as const, id: 'tu_1', name: 'lookup_depot', input: { slug: 'annex' } }],
    },
    { role: 'assistant' as const, content: [{ type: 'text' as const, text: 'The annex is open.' }] },
]

function writeFixture(purpose: string, body: unknown) {
    mkdirSync(path.join(fixtures, 'llm'), { recursive: true })
    writeFileSync(path.join(fixtures, 'llm', `${purpose}.json`), typeof body === 'string' ? body : JSON.stringify(body))
}

writeFixture('fixture-dockets', {
    purpose: 'fixture-dockets',
    entries: [
        { name: 'default', note: 'the fallback', request: null, response: 'No docket by that name.' },
        { name: 'wharf-hours', request: { messages: [user('When is the wharf open?')] }, response: 'From six.' },
        {
            name: 'annex-status',
            request: { system: 'steward', messages: [user('Is the annex open?')], tools: [lookupDepot] },
            response: null,
            conversation: depotTurns,
        },
        {
            name: 'overloaded',
            request: { messages: [user('Busy?')] },
            response: 'Part',
            failure: { reason: 'overloaded' },
        },
    ],
})

describe('what answered a caught request', () => {
    beforeEach(async () => {
        const { clearCaughtLlmRequests } = await import('./llm')
        clearCaughtLlmRequests()
    })

    test('a single-turn call names its file and the entry its request matched, and how it was called', async () => {
        const { createFakeLlm, listCaughtLlmRequests } = await import('./llm')
        const llm = createFakeLlm({ fixturesDir: fixtures })
        await llm.complete({ purpose: 'fixture-dockets', messages: [user('When is the wharf open?')] })
        for await (const chunk of llm.stream({ purpose: 'fixture-dockets', messages: [user('Anything else?')] })) {
            void chunk
        }
        const [complete, stream] = listCaughtLlmRequests()
        expect(complete).toMatchObject({
            call: 'complete',
            answer: {
                index: 1,
                file: path.relative(process.cwd(), path.join(fixtures, 'llm', 'fixture-dockets.json')),
                entry: 'wharf-hours',
                match: 'request',
                failure: null,
                turns: [{ role: 'assistant', content: [{ type: 'text', text: 'From six.' }] }],
            },
        })
        // No entry matched: the default answered, and says so.
        expect(stream).toMatchObject({ call: 'stream', answer: { entry: 'default', index: 0, match: 'default' } })
    })

    test("a tool loop's answer holds the recorded turns, the tool it asks for among them", async () => {
        const { createFakeLlm, listCaughtLlmRequests } = await import('./llm')
        const llm = createFakeLlm({ fixturesDir: fixtures })
        const result = await llm.runToolLoop({
            purpose: 'fixture-dockets',
            system: 'steward',
            messages: [user('Is the annex open?')],
            tools: [lookupDepot],
            execute: async () => '{"open":true}',
        })
        expect(result.text).toBe('The annex is open.')
        const [caught] = listCaughtLlmRequests()
        expect(caught).toMatchObject({ call: 'tool-loop', answer: { entry: 'annex-status', match: 'request' } })
        // The fixture's turns, never the live tool result the replay interleaved.
        expect(caught!.answer).toMatchObject({ turns: depotTurns })
        expect(JSON.stringify(caught!.answer)).not.toContain('"open":true')
    })

    test('an entry that fails says so, and the call still throws', async () => {
        const { createFakeLlm, listCaughtLlmRequests } = await import('./llm')
        const llm = createFakeLlm({ fixturesDir: fixtures })
        await expect(llm.complete({ purpose: 'fixture-dockets', messages: [user('Busy?')] })).rejects.toMatchObject({
            name: 'LlmUnavailableError',
        })
        expect(listCaughtLlmRequests()[0]).toMatchObject({ answer: { entry: 'overloaded', failure: 'overloaded' } })
    })

    test('a call nothing answers records the error with the file it looked for', async () => {
        const { createFakeLlm, listCaughtLlmRequests } = await import('./llm')
        const llm = createFakeLlm({ fixturesDir: fixtures })
        await expect(llm.complete({ purpose: 'fixture-never', messages: [user('lost')] })).rejects.toThrow(/llm:record/)
        await expect(llm.complete({ purpose: 'Not A Purpose', messages: [user('bad')] })).rejects.toThrow(/invalid/)
        const [missing, invalid] = listCaughtLlmRequests()
        expect(missing!.answer).toEqual({
            file: path.relative(process.cwd(), path.join(fixtures, 'llm', 'fixture-never.json')),
            error: expect.stringMatching(/no llm fixtures for purpose "fixture-never"/),
        })
        expect(invalid!.answer).toEqual({ file: null, error: 'invalid llm purpose: Not A Purpose' })
    })

    test('a hand-edited entry the replay cannot run is recorded as the Simulator can render it', async () => {
        writeFixture('fixture-torn', {
            purpose: 'fixture-torn',
            entries: [
                {
                    name: 'string-content',
                    request: { messages: [user('Torn?')], tools: [lookupDepot] },
                    response: null,
                    conversation: [{ role: 'assistant', content: 'The annex is open.' }, 5],
                },
                { name: 'object-response', request: { messages: [user('Object?')] }, response: { not: 'text' } },
                { name: 'fails-silently', request: null, response: null, failure: { reason: 'overloaded' } },
            ],
        })
        const { createFakeLlm, listCaughtLlmRequests } = await import('./llm')
        const llm = createFakeLlm({ fixturesDir: fixtures })
        // Replay reads the fixture as it is, and fails as it always has.
        await expect(
            llm.runToolLoop({
                purpose: 'fixture-torn',
                messages: [user('Torn?')],
                tools: [lookupDepot],
                execute: async () => '',
            }),
        ).rejects.toThrow()
        await llm.complete({ purpose: 'fixture-torn', messages: [user('Object?')] })
        await expect(llm.complete({ purpose: 'fixture-torn', messages: [user('other')] })).rejects.toMatchObject({
            name: 'LlmUnavailableError',
        })
        const [torn, object, silent] = listCaughtLlmRequests()
        expect(torn!.answer).toMatchObject({
            entry: 'string-content',
            turns: [{ role: 'assistant', content: [{ type: 'text', text: 'The annex is open.' }] }],
        })
        expect(object!.answer).toMatchObject({
            turns: [{ role: 'assistant', content: [{ type: 'text', text: '{"not":"text"}' }] }],
        })
        // A failing default with no answer recorded none, as the fixture list says.
        expect(silent!.answer).toMatchObject({ entry: 'fails-silently', failure: 'overloaded', turns: [] })
    })

    test('a tool loop records only the turns maxTurns lets it replay', async () => {
        const { createFakeLlm, listCaughtLlmRequests } = await import('./llm')
        const llm = createFakeLlm({ fixturesDir: fixtures })
        await llm.runToolLoop({
            purpose: 'fixture-dockets',
            system: 'steward',
            messages: [user('Is the annex open?')],
            tools: [lookupDepot],
            maxTurns: 1,
            execute: async () => '{}',
        })
        expect(listCaughtLlmRequests()[0]!.answer).toMatchObject({ turns: [depotTurns[0]] })
    })

    test("an error names the fixture file as the Simulator shows it, never the server's own path", async () => {
        const { createFakeLlm, listCaughtLlmRequests } = await import('./llm')
        const llm = createFakeLlm({ fixturesDir: fixtures })
        await expect(llm.complete({ purpose: 'fixture-never', messages: [user('lost')] })).rejects.toThrow(fixtures)
        const answer = listCaughtLlmRequests()[0]!.answer as { file: string; error: string }
        expect(answer.error).toContain(answer.file)
        // Relative to the working directory, which a scratch directory's path still ends like: look past the shown path.
        expect(answer.error.split(answer.file).join('')).not.toContain(path.join(fixtures, 'llm'))
    })

    test('listRecentLlmRequests reads the newest, newest first, up to its limit', async () => {
        const { createFakeLlm, listRecentLlmRequests } = await import('./llm')
        const llm = createFakeLlm({ fixturesDir: fixtures })
        for (const n of [1, 2, 3, 4]) await llm.complete({ purpose: 'fixture-dockets', messages: [user(`q${n}`)] })
        expect(listRecentLlmRequests(3).map((c) => c.messages[0]!.content)).toEqual(['q4', 'q3', 'q2'])
        expect(listRecentLlmRequests(10)).toHaveLength(4)
    })
})

describe('listLlmFixtures', () => {
    test('lists every purpose file, each entry with its question, turns and failure', async () => {
        const { listLlmFixtures } = await import('./llm')
        const [dockets] = listLlmFixtures(fixtures).filter((f) => f.purpose === 'fixture-dockets')
        expect(dockets).toMatchObject({
            file: path.relative(process.cwd(), path.join(fixtures, 'llm', 'fixture-dockets.json')),
            error: null,
        })
        expect(dockets!.entries).toEqual([
            {
                name: 'default',
                note: 'the fallback',
                match: 'default',
                question: null,
                turns: [{ role: 'assistant', content: [{ type: 'text', text: 'No docket by that name.' }] }],
                failure: null,
            },
            expect.objectContaining({ name: 'wharf-hours', match: 'request', question: 'When is the wharf open?' }),
            expect.objectContaining({ name: 'annex-status', question: 'Is the annex open?', turns: depotTurns }),
            expect.objectContaining({ name: 'overloaded', failure: 'overloaded' }),
        ])
    })

    test('names a file it cannot replay from, and skips a file whose name is no purpose', async () => {
        const dir = makeTestTmpDir('fake-llm-answers-broken-')
        mkdirSync(path.join(dir, 'llm'))
        writeFileSync(path.join(dir, 'llm', 'fixture-torn.json'), '{"purpose":')
        writeFileSync(path.join(dir, 'llm', 'fixture-bare.json'), '{"purpose":"fixture-bare"}')
        writeFileSync(path.join(dir, 'llm', 'Not A Purpose.json'), '{}')
        writeFileSync(path.join(dir, 'llm', 'notes.txt'), '')
        writeFileSync(
            path.join(dir, 'llm', 'fixture-sparse.json'),
            JSON.stringify({ entries: [{ request: { system: 'x' } }, 7, null] }),
        )
        const { listLlmFixtures } = await import('./llm')
        const listed = listLlmFixtures(dir)
        expect(listed.map((f) => f.purpose)).toEqual(['fixture-bare', 'fixture-sparse', 'fixture-torn'])
        expect(listed[0]).toMatchObject({ entries: [], error: 'no entries list' })
        // An entry missing what replay does not read is still listed, unnamed, with no question and no turns.
        expect(listed[1]!.entries).toEqual([
            { name: '', note: null, match: 'request', question: null, turns: [], failure: null },
        ])
        expect(listed[2]).toMatchObject({ entries: [], error: expect.any(String) })
    })

    test('an entry whose messages are not messages costs only its own file', async () => {
        const dir = makeTestTmpDir('fake-llm-answers-odd-')
        mkdirSync(path.join(dir, 'llm'))
        writeFileSync(
            path.join(dir, 'llm', 'fixture-odd.json'),
            JSON.stringify({ entries: [{ name: 'nulls', request: { messages: [null] }, response: 'x' }] }),
        )
        const { listLlmFixtures } = await import('./llm')
        expect(listLlmFixtures(dir)[0]!.entries).toMatchObject([{ name: 'nulls', question: null }])
    })

    test('is empty where fixtures/llm is a file, not a directory', async () => {
        const dir = makeTestTmpDir('fake-llm-answers-file-')
        writeFileSync(path.join(dir, 'llm'), '')
        const { listLlmFixtures } = await import('./llm')
        expect(listLlmFixtures(dir)).toEqual([])
    })

    test('lists a turn replay cannot run as the Simulator can render it, and a default only where replay reads one', async () => {
        const dir = makeTestTmpDir('fake-llm-answers-torn-list-')
        mkdirSync(path.join(dir, 'llm'))
        writeFileSync(
            path.join(dir, 'llm', 'fixture-torn.json'),
            JSON.stringify({
                entries: [
                    { name: 'string-content', request: null, conversation: [{ role: 'assistant', content: 'x' }, 5] },
                    { name: 'no-request', response: 'never used' },
                ],
            }),
        )
        const { listLlmFixtures } = await import('./llm')
        expect(listLlmFixtures(dir)[0]!.entries).toMatchObject([
            { match: 'default', turns: [{ role: 'assistant', content: [{ type: 'text', text: 'x' }] }] },
            { name: 'no-request', match: 'request', question: null },
        ])
    })

    test('is empty where there is no fixture directory', async () => {
        const { listLlmFixtures } = await import('./llm')
        expect(listLlmFixtures(path.join(data, 'nowhere'))).toEqual([])
    })
})

describe('llmRecordCommand', () => {
    afterEach(() => {
        vi.restoreAllMocks()
    })

    test('names pnpm llm:record only for an app whose package.json has the script', async () => {
        const { llmRecordCommand } = await import('./llm')
        const withScript = makeTestTmpDir('fake-llm-answers-app-')
        writeFileSync(path.join(withScript, 'package.json'), JSON.stringify({ scripts: { 'llm:record': 'tsx r.ts' } }))
        const without = makeTestTmpDir('fake-llm-answers-app-')
        writeFileSync(path.join(without, 'package.json'), JSON.stringify({ scripts: { dev: 'next dev' } }))
        const none = makeTestTmpDir('fake-llm-answers-app-')

        const cwd = vi.spyOn(process, 'cwd')
        cwd.mockReturnValue(withScript)
        expect(llmRecordCommand()).toBe('pnpm llm:record')
        cwd.mockReturnValue(without)
        expect(llmRecordCommand()).toBeNull()
        cwd.mockReturnValue(none)
        expect(llmRecordCommand()).toBeNull()
    })
})
