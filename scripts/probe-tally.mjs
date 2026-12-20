#!/usr/bin/env node
// The measured half of an adoption probe's tally (`.claude/commands/adoption-probe.md`, safeinsights/sssb#863): read the
// transcript of one adopter agent, a `claude -p --output-format stream-json --verbose` run, and count what the agent
// did rather than what it says it did.
//
//   node scripts/probe-tally.mjs --workspace <dir> --sssb <dir> <transcript.jsonl> [--json]
//
// `--workspace` is the agent's generated workspace and `--sssb` the read-only copy of SSSB's repository it was given.
// A transcript line is a stream-json event, or `{ "receivedAt": <unix seconds>, "event": <event> }` when the run's
// output was stamped as it arrived; a session's own transcript (`~/.claude/projects/<folder>/<session id>.jsonl`)
// reads the same, its lines carrying an ISO `timestamp`. Either time gives each gate run its wall time.
//
// It counts:
//   - files opened in SSSB's repository (Read, or a path named in a shell command);
//   - files opened under an installed `@sssb/*` package, the API index (`dist/api-index.md`) apart;
//   - gate runs (verify, lint, typecheck, tests, knip, `sssb` checks), each with its wall time and whether it failed;
//   - the plugin's commands the agent used (a `Skill` call naming `sssb:`);
//   - the run's own figures (turns, minutes, cost) from its closing `result` event.
// The friction log stays the agent's: whether a failure's message named the fix, and what would ship, are judgements.
//
// DEPENDENCY-FREE: plain Node, loaded directly.
import { readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const KIT_FILE =
    /(?:^|\/)node_modules\/(?:\.pnpm\/[^/]+\/node_modules\/)?@sssb\/[^/]+\/|(?:^|\/)node_modules\/\.pnpm\/@sssb\+/
const API_INDEX = /@sssb\/kit\/dist\/api-index\.md$/

/** The gates an adopter's workspace runs, each matched in a shell command; the first that matches names the run. */
const GATES = [
    ['verify', /\bpnpm\s+(?:run\s+)?verify\b/],
    ['test:contract', /\bpnpm\s+(?:run\s+)?test:contract\b/],
    ['test:e2e', /\bpnpm\s+(?:run\s+)?test:e2e\b|\bplaywright\s+test\b/],
    ['test:unit', /\bpnpm\s+(?:run\s+)?test(?::unit)?\b|\bvitest\b/],
    ['typecheck', /\bpnpm\s+(?:run\s+)?typecheck\b|\btsc\b/],
    ['lint', /\bpnpm\s+(?:run\s+)?lint(?::fix)?\b|\beslint\b/],
    ['knip', /\bknip\b/],
    ['sssb', /\bsssb\s+(?:doctor|check-[\w-]+|ci)\b/],
]

/**
 * The paths a shell command names that look like files (a dot in their last segment), absolute or relative to `cwd`.
 * A heuristic: it reads `cat a.ts`, `sed -n 1,20p a.ts` and `grep x a.ts` alike, and a path in a string that is no
 * file read (an `echo`) counts too.
 * @param {string} command
 * @param {string} cwd
 * @returns {string[]}
 */
export function pathsInCommand(command, cwd) {
    const found = new Set()
    for (const raw of command.split(/[\s;|&()<>]+/)) {
        const token = raw.replace(/^['"=]+|['",:]+$/g, '').replace(/^[a-zA-Z_]+=/, '')
        if (!token || token.startsWith('-') || token.includes('://')) continue
        const last = token.split('/').pop() ?? ''
        if (!/^[^.*?]*[^.]\.[A-Za-z0-9]+$/.test(last) && !token.includes('node_modules/@sssb/')) continue
        if (!token.includes('/') && !last.includes('.')) continue
        found.add(path.resolve(cwd, token))
    }
    return [...found]
}

/**
 * @param {string} text the transcript, one JSON event per line
 * @param {{ workspace: string, sssb: string }} roots absolute paths
 */
export function tallyTranscript(text, roots) {
    const workspace = path.resolve(roots.workspace)
    const sssb = path.resolve(roots.sssb)
    const inside = (file, root) => file === root || file.startsWith(root + path.sep)
    /** @type {Map<string, { gate: string | null, startedAt: number | null, kind: string }>} */
    const pending = new Map()
    const sssbFiles = new Set()
    const kitFiles = new Set()
    let apiIndexReads = 0
    /** @type {{ gate: string, command: string, seconds: number | null, failed: boolean }[]} */
    const gateRuns = []
    const pluginCommands = []
    let run = null

    const noteFile = (file) => {
        if (inside(file, sssb)) sssbFiles.add(path.relative(sssb, file))
        else if (API_INDEX.test(file)) apiIndexReads += 1
        else if (KIT_FILE.test(file))
            kitFiles.add(
                file.slice(file.lastIndexOf('@sssb')).replace(/^@sssb\+([^@]+)@[^/]+\/node_modules\/@sssb\//, '@sssb/'),
            )
    }

    for (const line of text.split('\n')) {
        if (!line.trim()) continue
        let parsed
        try {
            parsed = JSON.parse(line)
        } catch {
            continue
        }
        const event = parsed && typeof parsed === 'object' && 'event' in parsed ? parsed.event : parsed
        const stamped = typeof event?.timestamp === 'string' ? Date.parse(event.timestamp) / 1000 : NaN
        const at = typeof parsed?.receivedAt === 'number' ? parsed.receivedAt : Number.isNaN(stamped) ? null : stamped
        if (event?.type === 'result') {
            run = {
                turns: event.num_turns ?? null,
                minutes: typeof event.duration_ms === 'number' ? Math.round(event.duration_ms / 6000) / 10 : null,
                costUsd: typeof event.total_cost_usd === 'number' ? Math.round(event.total_cost_usd * 100) / 100 : null,
                outcome: event.subtype ?? null,
            }
            continue
        }
        const content = event?.message?.content
        if (!Array.isArray(content)) continue
        for (const part of content) {
            if (event.type === 'assistant' && part?.type === 'tool_use') {
                const input = part.input ?? {}
                if (part.name === 'Read' && typeof input.file_path === 'string') {
                    noteFile(path.resolve(workspace, input.file_path))
                } else if (part.name === 'Bash' && typeof input.command === 'string') {
                    for (const file of pathsInCommand(input.command, workspace)) noteFile(file)
                    const gate = GATES.find(([, pattern]) => pattern.test(input.command))?.[0] ?? null
                    if (gate) pending.set(part.id, { gate, startedAt: at, kind: 'gate', command: input.command })
                } else if (
                    part.name === 'Skill' &&
                    typeof input.skill === 'string' &&
                    input.skill.startsWith('sssb:')
                ) {
                    pluginCommands.push(input.skill)
                }
            } else if (event.type === 'user' && part?.type === 'tool_result' && pending.has(part.tool_use_id)) {
                const started = pending.get(part.tool_use_id)
                pending.delete(part.tool_use_id)
                const body = Array.isArray(part.content)
                    ? part.content.map((c) => (typeof c?.text === 'string' ? c.text : '')).join('\n')
                    : String(part.content ?? '')
                gateRuns.push({
                    gate: started.gate,
                    command: started.command.split('\n')[0].slice(0, 160),
                    seconds: at !== null && started.startedAt !== null ? Math.round(at - started.startedAt) : null,
                    failed: part.is_error === true || /^Exit code [1-9]/m.test(body),
                })
            }
        }
    }
    return {
        sssbFiles: [...sssbFiles].sort(),
        kitFiles: [...kitFiles].sort(),
        apiIndexReads,
        gateRuns,
        gateFailures: gateRuns.filter((g) => g.failed).length,
        pluginCommands,
        run,
        // a path inside the workspace is neither: the friction log's paths are relative to it
        workspace: path.basename(workspace),
    }
}

/** @param {ReturnType<typeof tallyTranscript>} t */
export function formatTally(t) {
    const lines = [
        `Files read in SSSB's repository: ${t.sssbFiles.length}`,
        ...t.sssbFiles.map((f) => `  ${f}`),
        `Kit files read (the API index apart): ${t.kitFiles.length}; the API index opened ${t.apiIndexReads} times`,
        ...t.kitFiles.map((f) => `  ${f}`),
        `Gate runs: ${t.gateRuns.length}, of which failed: ${t.gateFailures}`,
        ...t.gateRuns.map((g) => `  ${g.failed ? 'FAIL' : 'pass'} ${g.gate} ${g.seconds ?? '?'}s  ${g.command}`),
        `Plugin commands used: ${t.pluginCommands.length ? t.pluginCommands.join(', ') : 'none'}`,
        t.run
            ? `Run: ${t.run.outcome}, ${t.run.turns} turns, ${t.run.minutes} minutes, $${t.run.costUsd}`
            : 'Run: no result event (the run did not finish)',
    ]
    return lines.join('\n')
}

/** @param {string[]} argv */
export function main(argv, log = console.log) {
    const args = { json: false, workspace: '', sssb: '', file: '' }
    for (let i = 0; i < argv.length; i += 1) {
        if (argv[i] === '--json') args.json = true
        else if (argv[i] === '--workspace') args.workspace = argv[++i] ?? ''
        else if (argv[i] === '--sssb') args.sssb = argv[++i] ?? ''
        else args.file = argv[i]
    }
    if (!args.workspace || !args.sssb || !args.file) {
        console.error('usage: node scripts/probe-tally.mjs --workspace <dir> --sssb <dir> <transcript.jsonl> [--json]')
        return 2
    }
    const tally = tallyTranscript(readFileSync(args.file, 'utf8'), args)
    log(args.json ? JSON.stringify(tally, null, 2) : formatTally(tally))
    return 0
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
    process.exitCode = main(process.argv.slice(2))
}
