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

/**
 * The gates an adopter's workspace runs, each matched at the head of a simple command (after `time`, `timeout <n>`,
 * variable assignments, and `pnpm exec`, `pnpm` or `npx` before a tool), so `cat vitest.config.ts` or a `grep` for
 * `knip` in a log is no run. The first that matches names it.
 */
const GATES = [
    ['verify', /^pnpm\s+(?:run\s+)?verify\b/],
    ['test:contract', /^pnpm\s+(?:run\s+)?test:contract\b/],
    ['test:e2e', /^pnpm\s+(?:run\s+)?test:e2e\b|^playwright\s+test\b/],
    ['test:unit', /^pnpm\s+(?:run\s+)?test(?::unit|:coverage)?(?:\s|$)|^vitest(?:\s|$)/],
    ['typecheck', /^pnpm\s+(?:run\s+)?typecheck\b|^tsc(?:\s|$)/],
    ['lint', /^pnpm\s+(?:run\s+)?lint(?::fix)?(?:\s|$)|^eslint(?:\s|$)/],
    ['knip', /^pnpm\s+(?:run\s+)?knip\b|^knip(?:\s|$)/],
    ['sssb', /^sssb\s+(?:doctor|check-[\w-]+|ci)\b/],
]

/** What a gate prints when it fails, for a run whose exit code a pipe hid (`pnpm verify | tail`). */
const FAILED_OUTPUT =
    /\b\d+ failed\b|\berror TS\d+|✖ \d+ problems?|\bELIFECYCLE\b|exited with code [1-9]|\bTimed out \d+ms\b|^Unused (?:files|exports|exported types|dependencies)\b/m

/**
 * The gate a shell command runs, if any: the first simple command whose head is one.
 * @param {string} run the command, its heredocs taken out
 * @returns {[string, RegExp] | undefined} the gate's name and pattern
 */
export function gateOf(run) {
    for (const segment of run.split(/&&|\|\||[;|\n()]/)) {
        const head = segment
            .trim()
            .replace(/^(?:[A-Za-z_][\w]*=\S*\s+)+/, '')
            .replace(/^time\s+/, '')
            .replace(/^timeout\s+\d+\s+/, '')
            .replace(/^(?:[A-Za-z_][\w]*=\S*\s+)+/, '')
            .replace(/^(?:pnpm\s+exec|npx)\s+/, '')
        const found = GATES.find(([, pattern]) => pattern.test(head))
        if (found) return found
    }
    return undefined
}

/**
 * A shell command with its heredocs' bodies taken out: text an agent writes to a file (its friction log) names
 * commands and paths it neither runs nor reads.
 * @param {string} command
 */
export function withoutHeredocs(command) {
    const lines = command.split('\n')
    const kept = []
    let terminator = null
    for (const line of lines) {
        if (terminator !== null) {
            if (line.trim() === terminator) terminator = null
            continue
        }
        kept.push(line)
        const opened = /<<-?\s*(['"]?)([A-Za-z_][\w]*)\1/.exec(line)
        if (opened) terminator = opened[2]
    }
    return kept.join('\n')
}

/**
 * The paths a shell command names that look like files (a dot in their last segment), absolute or relative to the
 * directory the command is in at that point: `cwd`, then wherever each `cd` in it moved. A heuristic: it reads
 * `cat a.ts`, `sed -n 1,20p a.ts` and `grep x a.ts` alike, and a path in a string that is no file read (an `echo`)
 * counts too; a heredoc's body never does.
 * @param {string} command
 * @param {string} cwd
 * @returns {string[]}
 */
export function pathsInCommand(command, cwd) {
    const found = new Set()
    let dir = cwd
    for (const segment of withoutHeredocs(command).split(/&&|\|\||;|\n/)) {
        const cd = /^\s*cd\s+(['"]?)([^'"\s]+)\1\s*$/.exec(segment)
        if (cd) {
            dir = path.resolve(dir, cd[2])
            continue
        }
        for (const raw of segment.split(/[\s|()<>]+/)) {
            const token = raw.replace(/^['"=]+|['",:]+$/g, '').replace(/^[a-zA-Z_]+=/, '')
            if (!token || token.startsWith('-') || token.includes('://')) continue
            const last = token.split('/').pop() ?? ''
            if (/[*?]/.test(token) || !/^[^.].*\.[A-Za-z0-9]+$/.test(last)) continue
            found.add(path.resolve(dir, token))
        }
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
    /** @type {Map<string, { gate: string, startedAt: number | null, command: string, background: boolean }>} */
    const pending = new Map()
    const sssbFiles = new Set()
    const kitFiles = new Set()
    let apiIndexReads = 0
    /** @type {{ gate: string, command: string, seconds: number | null, failed: boolean | null }[]} */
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
                    const run = withoutHeredocs(input.command)
                    const match = gateOf(run)
                    if (match) {
                        const [gate] = match
                        pending.set(part.id, {
                            gate,
                            startedAt: at,
                            command: run.split('\n').find((line) => gateOf(line)) ?? run,
                            background: input.run_in_background === true,
                        })
                    }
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
                // a run sent to the background answers at once: its time and outcome are in its own output, not here
                const background = started.background || /running in background/i.test(body)
                gateRuns.push({
                    gate: started.gate,
                    command: started.command.slice(0, 160),
                    seconds:
                        background || at === null || started.startedAt === null
                            ? null
                            : Math.round(at - started.startedAt),
                    failed: background
                        ? null
                        : part.is_error === true || /^Exit code [1-9]/m.test(body) || FAILED_OUTPUT.test(body),
                })
            }
        }
    }
    return {
        sssbFiles: [...sssbFiles].sort(),
        kitFiles: [...kitFiles].sort(),
        apiIndexReads,
        gateRuns,
        gateFailures: gateRuns.filter((g) => g.failed === true).length,
        gateUnknown: gateRuns.filter((g) => g.failed === null).length,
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
        `Gate runs: ${t.gateRuns.length}, of which failed: ${t.gateFailures}, sent to the background (outcome in their own output): ${t.gateUnknown}`,
        ...t.gateRuns.map(
            (g) =>
                `  ${g.failed === null ? 'bg? ' : g.failed ? 'FAIL' : 'pass'} ${g.gate} ${g.seconds ?? '?'}s  ${g.command}`,
        ),
        `Plugin commands used: ${t.pluginCommands.length ? t.pluginCommands.join(', ') : 'none'}`,
        t.run
            ? `Run: ${t.run.outcome}, ${t.run.turns} turns, ${t.run.minutes} minutes, $${t.run.costUsd}`
            : "Run: no closing result event (a session's or subagent's own transcript has none; a headless run's means it did not finish)",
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
