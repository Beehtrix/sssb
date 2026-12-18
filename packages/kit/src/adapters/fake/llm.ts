import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import { llmTimeoutMs } from '../../core/llm-timeout'
import { LlmUnavailableError, type LlmUnavailableReason } from '../../ports/errors'
import type { LlmMessage, LlmPort, LlmRequest, LlmToolDef, LlmToolLoopRequest, LlmTurn } from '../../ports/llm'
import { writeJsonAtomic } from './atomic-write'
import { isHostedDemo } from './world-budget'
import { dataDir } from './data-dir'

/**
 * Deterministic replay of versioned fixtures (ADR-0009). Fixture files live in fixtures/llm/
 * (committed).
 *
 * Single-turn (`complete`/`stream`): lookup by exact hash of {model, system, messages} -> the
 * entry's `response`; else the purpose's default `response`; else a loud "record" error.
 *
 * Tool loops (`runToolLoop`): entries grow an optional `conversation` — the recorded
 * sequence of model outputs (assistant turns, incl. tool_use requests). REPLAY drives those turns
 * one at a time; between them the APP's `execute` runs LIVE against the fake world, so the tool
 * RESULTS are real even though the model's utterances are canned (the replay-honesty split). The
 * fixture never stores tool results. Matching is the same purpose+hash idea, extended to cover the
 * tools + messages shape, with the same default-entry fallback (a `response`-only default becomes
 * a one-turn text conversation).
 *
 * REQUEST CATCH: before any fixture lookup, every request is also written to .data/llm-requests/
 * (the same port-as-catch-point shape as the fake email adapter, ADR-0011). A fixture proves what
 * the app does with an answer; the catch proves what the app put into the prompt. It is recorded
 * first so a request that matches no fixture — and so throws — is still inspectable. Once the lookup has run, the
 * caught request is written again with its `answer`: which fixture file and entry answered, matched how, and the
 * recorded turns it replays, or the error that no entry answered. The Simulator's LLM tab
 * (@sssb/kit/server-lib/simulator-api) shows both, beside every fixture `listLlmFixtures` reads
 * (safeinsights/sssb#116).
 */

interface LlmFixtureEntry {
    name: string
    /** Free-form provenance (e.g. "hand-authored pending re-record") — ignored by replay. */
    note?: string
    /** null request = the purpose's default/fallback. */
    request: { model?: string; system?: string; messages: LlmMessage[]; tools?: LlmToolDef[] } | null
    /** Single-turn answer for complete/stream. */
    response: string | null
    /** Recorded model outputs for a tool loop (assistant turns incl. tool_use), turn by turn. */
    conversation?: LlmTurn[] | null
    /**
     * Replay a call that FAILS: the entry's answer is delivered as far as a real failure would have delivered it, then
     * the call throws `LlmUnavailableError(reason)`, as the real adapter does when the provider fails mid-answer
     * (`safeinsights/sssb#145`). `complete` throws before returning any text; `stream` yields `response` (the partial
     * answer), then throws; `runToolLoop` runs every recorded tool call, live, then throws in place of the final
     * answer. A fixture for the failure path of a screen or a route: its `request` is matched like any other entry's.
     */
    failure?: { reason: LlmUnavailableReason } | null
}

export interface LlmFixtureFile {
    purpose: string
    entries: LlmFixtureEntry[]
}

/** How a call was made: `complete`, `stream` or `runToolLoop` (`tool-loop`). */
export type LlmCallKind = 'complete' | 'stream' | 'tool-loop'

/**
 * What answered a caught request. A fixture entry: its file (relative to the working directory, the app's own
 * directory under `next dev`), its `name` and place in the file, whether it was matched by its recorded `request` or
 * is the purpose's default (`request: null`), the failure it replays, and the recorded turns replay drives from it: a
 * tool loop's `conversation` up to the call's `maxTurns` (the model's turns, `tool_use` included; the tool RESULTS are
 * live and never in the fixture), a single-turn `response` as one text turn, or none for a failing entry with no
 * answer; only well-formed turns, whatever a hand edit left in the file. Or the error the lookup threw, when nothing
 * answered (no fixture file, a file that does not parse, no matching entry and no default), with the file it looked
 * for (null for a purpose that names no file).
 */
export type LlmAnswer =
    | {
          file: string
          entry: string
          /** Its place in the file's `entries`, which tells it apart from another of the same name. */
          index: number
          match: 'request' | 'default'
          failure: LlmUnavailableReason | null
          turns: LlmTurn[]
      }
    | { file: string | null; error: string }

export interface CaughtLlmRequest {
    id: string
    at: string
    purpose: string
    /** How it was called. Absent from a request caught before safeinsights/sssb#116 (a snapshot's). */
    call?: LlmCallKind
    system: string | null
    messages: LlmMessage[]
    /** Tool loops only: the model-facing tool definitions. The app's `execute` closure is never caught. */
    tools: LlmToolDef[] | null
    /** What answered, once the lookup has run (`LlmAnswer`). Absent while it runs, from an older catch, and where the
     *  second write failed. */
    answer?: LlmAnswer
}

let counter = 0

/** Writes the request into the catch store. Ids sort oldest-first as strings; the counter breaks ties
 *  within one millisecond of one process (its six-digit pad keeps a long-lived process's ids sorting
 *  numerically), and the pid keeps two processes sharing one `.data` (a dev server and a script) from
 *  minting the same id and overwriting each other's catch. */
async function catchRequest(
    request: { purpose: string; system?: string; messages: LlmMessage[] },
    tools: LlmToolDef[] | null,
    call: LlmCallKind,
): Promise<CaughtLlmRequest> {
    const caught: CaughtLlmRequest = {
        id: `${Date.now()}-${process.pid}-${(counter++).toString().padStart(6, '0')}`,
        at: new Date().toISOString(),
        purpose: request.purpose,
        call,
        system: request.system ?? null,
        messages: request.messages,
        tools: tools && tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })),
    }
    // A hosted demo keeps no catch: its visitors are anyone, and the Simulator's LLM tab, which alone reads the store,
    // is not served there (what one visitor asked is no other's to read; safeinsights/sssb#829). Without the file the
    // answer is not recorded either (`recordAnswer`).
    if (isHostedDemo()) return caught
    await writeJsonAtomic(caughtPath(caught.id), caught)
    return caught
}

const caughtPath = (id: string) => path.join(dataDir('llm-requests'), `${id}.json`)

/**
 * Writes the caught request again, with what answered it, unless a reset or restore has already removed it; one that
 * lands during the write itself can leave it behind (docs/decision-log.md, "The Simulator's LLM tab reads the fake
 * adapter").
 */
async function recordAnswer(caught: CaughtLlmRequest, answer: LlmAnswer): Promise<void> {
    if (!existsSync(caughtPath(caught.id))) return
    try {
        await writeJsonAtomic(caughtPath(caught.id), { ...caught, answer })
    } catch {
        // What answered is for the Simulator to show, never part of the call: a store a reset emptied meanwhile (the
        // write's directory gone) must neither fail the call nor hide its own error.
    }
}

function hashLlmRequest(request: LlmRequest): string {
    const canonical = JSON.stringify({
        model: request.model ?? null,
        system: request.system ?? null,
        messages: request.messages,
    })
    return createHash('sha256').update(canonical).digest('hex')
}

/** Tool loops hash the tools + messages shape too, so an entry is matched to the request that
 *  built its tool set. Tools are canonicalized to their serializable {name, description,
 *  inputSchema} so the app's `execute` closure never enters the hash. */
function hashToolLoop(request: {
    model?: string
    system?: string
    messages: LlmMessage[]
    tools?: LlmToolDef[]
}): string {
    const canonical = JSON.stringify({
        model: request.model ?? null,
        system: request.system ?? null,
        messages: request.messages,
        tools: (request.tools ?? []).map((t) => ({
            name: t.name,
            description: t.description,
            inputSchema: t.inputSchema,
        })),
    })
    return createHash('sha256').update(canonical).digest('hex')
}

const PURPOSE_PATTERN = /^[a-z0-9-]+$/

function fixturePath(purpose: string, fixturesDir?: string): string {
    if (!PURPOSE_PATTERN.test(purpose)) throw new Error(`invalid llm purpose: ${purpose}`)
    return path.join(fixturesRoot(fixturesDir), 'llm', `${purpose}.json`)
}

function fixturesRoot(fixturesDir?: string): string {
    // Fixtures are app-scoped (apps/<app>/fixtures), and the working directory IS the app for every
    // command that runs the app (next dev/build, pnpm llm:record). APP_FIXTURES_DIR overrides that for
    // runners whose cwd is the repo root — the unit suite runs every app's tests in one pass from
    // there. Same override shape as APP_DATA_DIR.
    return fixturesDir ?? process.env['APP_FIXTURES_DIR'] ?? path.join(process.cwd(), 'fixtures')
}

/** A fixture file's path as the Simulator shows it: relative to the working directory, the app's own directory. */
const shownPath = (file: string) => path.relative(process.cwd(), file) || file

/** The shown path of a purpose's fixture file, or null for a purpose that names none. */
const shownFixturePath = (purpose: string, fixturesDir?: string) =>
    PURPOSE_PATTERN.test(purpose) ? shownPath(fixturePath(purpose, fixturesDir)) : null

function readFixture(purpose: string, fixturesDir?: string): LlmFixtureFile {
    const file = fixturePath(purpose, fixturesDir)
    if (!existsSync(file)) {
        throw new Error(`no llm fixtures for purpose "${purpose}" — create ${file} and run pnpm llm:record`)
    }
    return JSON.parse(readFileSync(file, 'utf8')) as LlmFixtureFile
}

/** What a single-turn replay answers: the text, the failure the entry says ends it, if any, and which entry it is. */
interface Answer {
    text: string
    failure: LlmUnavailableReason | undefined
    entry: string
    index: number
    match: 'request' | 'default'
    /** What the entry records: its `response` as one text turn, or none for a failing entry that has no answer. */
    turns: LlmTurn[]
}

function lookup(request: LlmRequest, fixturesDir?: string): Answer {
    const fixture = readFixture(request.purpose, fixturesDir)
    const hash = hashLlmRequest(request)
    for (const [index, entry] of fixture.entries.entries()) {
        if (entry.request && entry.response !== null) {
            const entryHash = hashLlmRequest({ ...entry.request, purpose: request.purpose } as LlmRequest)
            if (entryHash === hash) {
                return {
                    text: entry.response,
                    failure: entry.failure?.reason,
                    entry: entry.name,
                    index,
                    match: 'request',
                    turns: textTurns(entry.response),
                }
            }
        }
    }
    // A default entry with a `failure` fails whatever answer it has, none included (`safeinsights/sssb#249`): it is the
    // entry the person wrote to see the failure, and a plain "no default entry" error would hide it. An empty answer is a
    // real one for it too: a call that fails before its first word.
    const fallbackIndex = fixture.entries.findIndex(
        (e) => e.request === null && (typeof e.response === 'string' || e.failure?.reason),
    )
    const fallback = fixture.entries[fallbackIndex]
    if (fallback) {
        return {
            text: fallback.response ?? '',
            failure: fallback.failure?.reason,
            entry: fallback.name,
            index: fallbackIndex,
            match: 'default',
            turns: typeof fallback.response === 'string' ? textTurns(fallback.response) : [],
        }
    }
    throw new Error(
        `no matching llm fixture in ${fixturePath(request.purpose, fixturesDir)} (hash ${hash.slice(0, 12)}…) and no default entry`,
    )
}

/** Resolve the recorded conversation (assistant model-outputs) for a tool-loop request. A default
 *  entry may carry a full `conversation` OR a single `response`, which becomes a one-turn text
 *  conversation — so a general question (no matching entry) still replays the deterministic answer. */
function lookupToolLoop(
    request: LlmToolLoopRequest,
    fixturesDir?: string,
): {
    conversation: LlmTurn[]
    failure: LlmUnavailableReason | undefined
    entry: string
    index: number
    match: 'request' | 'default'
} {
    const fixture = readFixture(request.purpose, fixturesDir)
    const hash = hashToolLoop(request)
    for (const [index, entry] of fixture.entries.entries()) {
        if (entry.request && entry.conversation && entry.conversation.length > 0) {
            if (hashToolLoop(entry.request) === hash) {
                return {
                    conversation: entry.conversation,
                    failure: entry.failure?.reason,
                    entry: entry.name,
                    index,
                    match: 'request',
                }
            }
        }
    }
    // The same default entry `lookup` picks, with a recorded conversation counting as an answer too.
    const fallbackIndex = fixture.entries.findIndex(
        (e) => e.request === null && (typeof e.response === 'string' || e.conversation?.length || e.failure?.reason),
    )
    const fallback = fixture.entries[fallbackIndex]
    const failure = fallback?.failure?.reason
    if (fallback) {
        const found = { failure, entry: fallback.name, index: fallbackIndex, match: 'default' as const }
        if (fallback.conversation && fallback.conversation.length > 0) {
            return { conversation: fallback.conversation, ...found }
        }
        if (typeof fallback.response === 'string') return { conversation: textTurns(fallback.response), ...found }
        // A failing default entry with no answer to replay still fails (`safeinsights/sssb#249`), after no turns.
        if (failure) return { conversation: [], ...found }
    }
    throw new Error(
        `no matching llm tool-loop fixture in ${fixturePath(request.purpose, fixturesDir)} (hash ${hash.slice(0, 12)}…) and no default entry`,
    )
}

/** A single-turn answer as the one text turn a tool loop would replay it as. */
const textTurns = (text: string): LlmTurn[] => [{ role: 'assistant', content: [{ type: 'text', text }] }]

/**
 * The turns of a fixture as the Simulator can render them, whatever a hand edit left there: a turn that is not an
 * object is dropped, a turn whose `content` is a string becomes one text block, a block of a kind the port does not
 * name is dropped, and every text a block shows is a string. Replay itself reads the fixture as it is.
 */
function wellFormedTurns(turns: unknown): LlmTurn[] {
    if (!Array.isArray(turns)) return []
    const shown = (value: unknown) => (typeof value === 'string' ? value : (JSON.stringify(value) ?? ''))
    return turns.flatMap((turn): LlmTurn[] => {
        if (typeof turn !== 'object' || turn === null) return []
        const { role, content } = turn as { role?: unknown; content?: unknown }
        const blocks: unknown[] =
            typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : []
        return [
            {
                role: role === 'user' ? 'user' : 'assistant',
                content: blocks.flatMap((block): LlmTurn['content'] => {
                    if (typeof block !== 'object' || block === null) return []
                    const b = block as Record<string, unknown>
                    if (b['type'] === 'text') return [{ type: 'text', text: shown(b['text']) }]
                    if (b['type'] === 'tool_use') {
                        return [{ type: 'tool_use', id: shown(b['id']), name: shown(b['name']), input: b['input'] }]
                    }
                    if (b['type'] === 'tool_result') {
                        return [{ type: 'tool_result', toolUseId: shown(b['toolUseId']), content: shown(b['content']) }]
                    }
                    return []
                }),
            },
        ]
    })
}

function textOf(turn: LlmTurn): string {
    return turn.content
        .filter((b): b is Extract<typeof b, { type: 'text' }> => b.type === 'text')
        .map((b) => b.text)
        .join('')
}

/** The error a failing fixture entry replays as: the one the real adapter throws for the same provider failure. */
const fixtureFailure = (reason: LlmUnavailableReason) =>
    new LlmUnavailableError(reason, `llm ${reason} (the fixture entry says the call fails)`)

export interface FakeLlmOptions {
    /** Where `llm/<purpose>.json` is read from. Default `APP_FIXTURES_DIR`, else `fixtures/` under the working directory. */
    fixturesDir?: string
    /** Write each request to the catch store (`.data/llm-requests/`) as the app's own adapter does. Default true. */
    catchRequests?: boolean
}

/**
 * Replay is instant, so it never times out and never rate-limits; what it keeps from the real adapter is the check
 * of `timeoutMs`, so a caller's bad value (`0`, `NaN`, a string) fails under `pnpm dev` and its tests, not first in
 * production, and a fixture entry's `failure`, which makes a call fail the way the real adapter's does after the same
 * text (`LlmFixtureEntry.failure`). A route's 503 for `LlmUnavailableError` is proved with the error thrown by hand, as
 * the app's `respond.test.ts` does.
 */
export function createFakeLlm(options: FakeLlmOptions = {}): LlmPort {
    const { fixturesDir, catchRequests = true } = options
    // The lookup runs between the two writes: the request is caught before it (so one that throws is still caught), and
    // written again after it with what answered, or with the error that nothing did.
    const answered = async <T>(
        request: Parameters<typeof catchRequest>[0],
        tools: LlmToolDef[] | null,
        call: LlmCallKind,
        find: () => T,
        describe: (found: T) => Omit<Extract<LlmAnswer, { entry: string }>, 'file'>,
    ): Promise<T> => {
        const caught = catchRequests ? await catchRequest(request, tools, call) : null
        let found: T
        try {
            found = find()
        } catch (error) {
            if (caught) {
                const file = shownFixturePath(request.purpose, fixturesDir)
                const message = error instanceof Error ? error.message : String(error)
                // The Simulator shows the file as it shows every other, relative to the app, never the server's own path.
                const shown =
                    file === null ? message : message.split(fixturePath(request.purpose, fixturesDir)).join(file)
                await recordAnswer(caught, { file, error: shown })
            }
            throw error
        }
        // The lookup has read the file, so its purpose is a valid one and its path is known.
        if (caught) {
            const described = describe(found)
            await recordAnswer(caught, {
                file: shownPath(fixturePath(request.purpose, fixturesDir)),
                ...described,
                // A hand-edited fixture may hold what replay never reads (an entry with no name, a failure that is no
                // reason, turns it cannot run); the Simulator renders only well-formed ones.
                entry: typeof described.entry === 'string' ? described.entry : '',
                failure: typeof described.failure === 'string' ? described.failure : null,
                turns: wellFormedTurns(described.turns),
            })
        }
        return found
    }
    const single = (answer: Answer) => ({
        entry: answer.entry,
        index: answer.index,
        match: answer.match,
        failure: answer.failure ?? null,
        turns: answer.turns,
    })
    return {
        async complete(request) {
            llmTimeoutMs(request.timeoutMs)
            const { text, failure } = await answered(
                request,
                null,
                'complete',
                () => lookup(request, fixturesDir),
                single,
            )
            if (failure) throw fixtureFailure(failure)
            return { text }
        },

        async *stream(request) {
            // A generator body runs on first iteration, so the catch lands when the stream is consumed —
            // the point a real adapter would open its connection too.
            llmTimeoutMs(request.timeoutMs)
            const { text, failure } = await answered(
                request,
                null,
                'stream',
                () => lookup(request, fixturesDir),
                single,
            )
            // Word-chunked so streaming UIs exercise their incremental path deterministically.
            for (const chunk of text.split(/(?<= )/)) yield chunk
            // The text is what the stream delivered before it failed: it ends in an error, never quietly.
            if (failure) throw fixtureFailure(failure)
        },

        async runToolLoop(request) {
            llmTimeoutMs(request.timeoutMs)
            const { conversation, failure } = await answered(
                request,
                request.tools,
                'tool-loop',
                () => lookupToolLoop(request, fixturesDir),
                (found) => ({
                    entry: found.entry,
                    index: found.index,
                    match: found.match,
                    failure: found.failure ?? null,
                    // The turns replay drives: no more than `maxTurns`, as the loop below.
                    turns: found.conversation.slice(0, request.maxTurns ?? 6),
                }),
            )
            const turns: LlmTurn[] = []
            const maxTurns = request.maxTurns ?? 6
            for (let i = 0; i < conversation.length && i < maxTurns; i++) {
                const assistantTurn = conversation[i]!
                turns.push(assistantTurn)
                const toolUses = assistantTurn.content.filter(
                    (b): b is Extract<typeof b, { type: 'tool_use' }> => b.type === 'tool_use',
                )
                if (toolUses.length === 0) {
                    if (failure) throw fixtureFailure(failure)
                    return { text: textOf(assistantTurn), turns }
                }
                // Relay each tool_use to the app's executor LIVE — the result is real, not canned.
                const resultBlocks: LlmTurn['content'] = []
                for (const call of toolUses) {
                    // Defense-in-depth: a tool_use naming a tool the app never supplied (a hand-edited
                    // fixture, say) is refused here, before any execute dispatch could mis-route it.
                    const known = request.tools.some((t) => t.name === call.name)
                    const result = known
                        ? await request.execute({ name: call.name, input: call.input })
                        : `unknown tool: ${call.name}`
                    resultBlocks.push({ type: 'tool_result', toolUseId: call.id, content: result })
                }
                turns.push({ role: 'user', content: resultBlocks })
            }
            // The failure replaces the final answer, wherever the recorded turns ran out.
            if (failure) throw fixtureFailure(failure)
            // Ran out of recorded turns (or hit maxTurns) with no terminal text-only turn: return the
            // last assistant text we have rather than throwing — a truncated replay is still honest.
            const lastAssistant = [...turns].reverse().find((t) => t.role === 'assistant')
            return { text: lastAssistant ? textOf(lastAssistant) : '', turns }
        },
    }
}

export const fakeLlm: LlmPort = createFakeLlm()

/** Simulated-mode-only: every caught request, oldest first, optionally narrowed to one purpose (NOT part of LlmPort). */
export function listCaughtLlmRequests(purpose?: string): CaughtLlmRequest[] {
    const dir = dataDir('llm-requests')
    return readdirSync(dir)
        .filter((f) => f.endsWith('.json'))
        .map((f) => JSON.parse(readFileSync(path.join(dir, f), 'utf8')) as CaughtLlmRequest)
        .filter((caught) => purpose === undefined || caught.purpose === purpose)
        .sort((a, b) => (a.id < b.id ? -1 : 1))
}

/**
 * Simulated-mode-only: the `limit` most recent caught requests, newest first (NOT part of LlmPort). Reads only those
 * files, however many a long dev session leaves (it still lists their names); the file names are the ids, which sort
 * oldest-first as strings.
 */
export function listRecentLlmRequests(limit: number): CaughtLlmRequest[] {
    const dir = dataDir('llm-requests')
    const recent: CaughtLlmRequest[] = []
    const files = readdirSync(dir)
        .filter((f) => f.endsWith('.json'))
        .sort()
        .reverse()
    for (const file of files) {
        if (recent.length >= limit) break
        try {
            recent.push(JSON.parse(readFileSync(path.join(dir, file), 'utf8')) as CaughtLlmRequest)
        } catch {
            // A reset or a restore may empty the store between the listing and the read.
        }
    }
    return recent
}

/**
 * Simulated-mode-only: the app's re-record command, `pnpm llm:record`, where the app's `package.json` (in the working
 * directory, the app's own) has an `llm:record` script, else null (NOT part of LlmPort).
 */
export function llmRecordCommand(): string | null {
    try {
        const manifest = JSON.parse(readFileSync(path.join(process.cwd(), 'package.json'), 'utf8')) as {
            scripts?: Record<string, unknown>
        }
        return typeof manifest.scripts?.['llm:record'] === 'string' ? 'pnpm llm:record' : null
    } catch {
        return null
    }
}

/** Simulated-mode-only: forget every caught request (NOT part of LlmPort). */
export function clearCaughtLlmRequests(): void {
    const dir = dataDir('llm-requests')
    for (const file of readdirSync(dir)) {
        if (file.endsWith('.json')) rmSync(path.join(dir, file), { force: true })
    }
}

/** One entry of a fixture file, as the Simulator's LLM tab lists it. */
export interface LlmFixtureEntrySummary {
    name: string
    note: string | null
    /** `default` for an entry with `request: null` (replay answers with the first that has an answer), else `request`:
     *  it answers its recorded request, or nothing where it has none. */
    match: 'request' | 'default'
    /** The recorded request's last user message, the question it answers; null where there is none. */
    question: string | null
    /** Its recorded `conversation`, else its `response` as one text turn, else none (an entry that only fails). */
    turns: LlmTurn[]
    failure: LlmUnavailableReason | null
}

/** One fixture file (`llm/<purpose>.json`), as the Simulator's LLM tab lists it. */
export interface LlmFixtureSummary {
    purpose: string
    /** Relative to the working directory, as `LlmAnswer.file` is. */
    file: string
    entries: LlmFixtureEntrySummary[]
    /** Why the file cannot be listed (it cannot be read or parsed, holds no `entries` list, or an entry cannot be
     *  read); its entries are then empty. */
    error: string | null
}

/**
 * Simulated-mode-only: every fixture file the fake adapter replays from, by purpose, each with its entries (NOT part of
 * LlmPort: a real adapter has no fixtures). Read from the same directory the adapter reads (`fixturesDir`, else
 * `APP_FIXTURES_DIR`, else `fixtures/` under the working directory); a file whose name is no purpose is not one.
 */
export function listLlmFixtures(fixturesDir?: string): LlmFixtureSummary[] {
    const dir = path.join(fixturesRoot(fixturesDir), 'llm')
    let files: string[]
    try {
        files = readdirSync(dir)
    } catch {
        // No fixture directory (or something else by its name): nothing to replay from.
        return []
    }
    return files
        .filter((f) => f.endsWith('.json') && PURPOSE_PATTERN.test(f.slice(0, -'.json'.length)))
        .sort()
        .map((f): LlmFixtureSummary => {
            const purpose = f.slice(0, -'.json'.length)
            const file = shownPath(path.join(dir, f))
            let parsed: unknown
            try {
                parsed = JSON.parse(readFileSync(path.join(dir, f), 'utf8'))
            } catch (error) {
                // A read error names the file by its server path; the Simulator names it as it names every other.
                const message = error instanceof Error ? error.message : String(error)
                return { purpose, file, entries: [], error: message.split(path.join(dir, f)).join(file) }
            }
            const entries = (parsed as Partial<LlmFixtureFile> | null)?.entries
            if (!Array.isArray(entries)) return { purpose, file, entries: [], error: 'no entries list' }
            try {
                return {
                    purpose,
                    file,
                    entries: entries
                        .filter((e): e is LlmFixtureEntry => typeof e === 'object' && e !== null)
                        .map(summarizeEntry),
                    error: null,
                }
            } catch (error) {
                // One odd entry costs its file, never the listing.
                return { purpose, file, entries: [], error: error instanceof Error ? error.message : String(error) }
            }
        })
}

function summarizeEntry(entry: LlmFixtureEntry): LlmFixtureEntrySummary {
    // A hand-edited file may leave out what replay does not read, so nothing here assumes a field is there.
    const messages = Array.isArray(entry.request?.messages) ? entry.request.messages : []
    const question = [...messages].reverse().find((m) => m?.role === 'user')?.content ?? null
    const turns = wellFormedTurns(
        Array.isArray(entry.conversation) && entry.conversation.length > 0
            ? entry.conversation
            : typeof entry.response === 'string'
              ? textTurns(entry.response)
              : [],
    )
    return {
        name: typeof entry.name === 'string' ? entry.name : '',
        note: typeof entry.note === 'string' ? entry.note : null,
        // As replay reads it: only `request: null` is a default (and of those, the first with an answer, the one the
        // answered call names), and an entry with no request at all answers nothing.
        match: entry.request === null ? 'default' : 'request',
        question: typeof question === 'string' ? question : null,
        turns,
        failure: typeof entry.failure?.reason === 'string' ? entry.failure.reason : null,
    }
}
