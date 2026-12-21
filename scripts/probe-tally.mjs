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

const KIT_FILE = /(?:^|\/)node_modules\/(?:\.pnpm\/[^/]+\/node_modules\/)?@sssb\/[^/]+\//
const API_INDEX = /@sssb\/kit\/dist\/api-index\.md$/

/** A package script that is a gate, by the name `pnpm <script>`, `pnpm run <script>` or `npm run <script>` gives it. */
const GATE_SCRIPTS = {
    verify: 'verify',
    'test:contract': 'test:contract',
    'test:e2e': 'test:e2e',
    test: 'test:unit',
    'test:unit': 'test:unit',
    'test:coverage': 'test:unit',
    typecheck: 'typecheck',
    lint: 'lint',
    'lint:fix': 'lint',
    knip: 'knip',
    'sssb:doctor': 'sssb',
    'check:fences': 'sssb',
    'check:e2e': 'sssb',
    'check:demo-size': 'sssb',
    jscpd: 'jscpd',
    synth: 'synth',
    'e2e:demo-static': 'test:e2e',
}

/** What a gate prints when it fails or never ran, for a run whose exit code a pipe hid (`pnpm verify | tail`). */
const FAILED_OUTPUT =
    /\b[1-9]\d* failed\b|\berror TS\d+|✖ \d+ problems?|\bELIFECYCLE\b|exited with code [1-9]|\bTimed out \d+ms\b|^Unused (?:files|exports|exported types|dependencies)\b|: command not found$/m

/** What the Bash tool answers for a command it sent to the background. */
const BACKGROUND_ANSWER = /^Command running in background with ID:/m

/**
 * A shell command read the way the shell splits it, for counting rather than running: its simple commands, each a
 * list of words with quotes removed, in order, with `{ open: true }` and `{ close: true }` marking a subshell's
 * bounds. A heredoc's body and a comment are dropped (text an agent writes to a file names commands it does not run),
 * a here-string's word too, and an output redirection's target (a write, not a read). Quotes are honoured, so a
 * separator, a parenthesis or a `<<` inside them is text; a `$(...)` inside double quotes is text too, not a command.
 * @param {string} command
 * @returns {({ words: string[] } | { open: true } | { close: true })[]}
 */
export function shellCommands(command) {
    /** @type {({ words: string[] } | { open: true } | { close: true })[]} */
    const out = []
    let words = []
    /** @type {string | null} */
    let word = null
    let skipNext = false
    /** @type {string[]} */
    const heredocs = []
    const endWord = () => {
        if (word !== null) {
            if (skipNext) skipNext = false
            else words.push(word)
        }
        word = null
    }
    const endCommand = () => {
        endWord()
        if (words.length) out.push({ words })
        words = []
    }
    const s = command
    let i = 0
    while (i < s.length) {
        const c = s[i]
        if (c === '\n') {
            endCommand()
            i += 1
            for (const terminator of heredocs.splice(0)) {
                // skip the body: every line up to the one that is the terminator alone
                while (i < s.length) {
                    const end = s.indexOf('\n', i)
                    const line = s.slice(i, end === -1 ? s.length : end)
                    i = end === -1 ? s.length : end + 1
                    if (line.trim() === terminator) break
                }
            }
        } else if (c === ' ' || c === '\t') {
            endWord()
            i += 1
        } else if (c === '\\') {
            if (s[i + 1] !== '\n') word = (word ?? '') + (s[i + 1] ?? '')
            i += 2
        } else if (c === "'") {
            const end = s.indexOf("'", i + 1)
            word = (word ?? '') + s.slice(i + 1, end === -1 ? s.length : end)
            i = end === -1 ? s.length : end + 1
        } else if (c === '"') {
            let j = i + 1
            let text = ''
            while (j < s.length && s[j] !== '"') {
                if (s[j] === '\\' && j + 1 < s.length) {
                    // inside double quotes a backslash escapes only these; before anything else it stays
                    text += '$`"\\\n'.includes(s[j + 1]) ? s[j + 1] : s[j] + s[j + 1]
                    j += 2
                } else {
                    text += s[j]
                    j += 1
                }
            }
            word = (word ?? '') + text
            i = j + 1
        } else if (c === '#' && word === null) {
            const end = s.indexOf('\n', i)
            i = end === -1 ? s.length : end
        } else if (c === '<' && s.startsWith('<<<', i)) {
            endWord()
            skipNext = true
            i += 3
        } else if (c === '<' && s[i + 1] === '<') {
            endWord()
            i += s[i + 2] === '-' ? 3 : 2
            while (s[i] === ' ' || s[i] === '\t') i += 1
            const delimiter = /^\\?(['"]?)([^\s'"<>;&|()]+)\1/.exec(s.slice(i))
            if (delimiter) {
                heredocs.push(delimiter[2])
                i += delimiter[0].length
            }
        } else if ((c === '<' || c === '>') && s[i + 1] === '(') {
            // process substitution: a command of its own, not a redirection
            endCommand()
            skipNext = false
            out.push({ open: true })
            i += 2
        } else if (c === '$' && s.startsWith('$((', i)) {
            // arithmetic: no command, no heredoc, no path
            const end = s.indexOf('))', i + 3)
            i = end === -1 ? s.length : end + 2
        } else if (c === '>' || c === '<') {
            if (word !== null && /^\d+$/.test(word)) word = null // a file descriptor (`2>&1`), not a word
            endWord()
            const output = c === '>'
            i += 1
            while (s[i] === '>' || s[i] === '|') i += 1
            if (s[i] === '&' && /\d|-/.test(s[i + 1] ?? '')) i += 2
            else if (output) skipNext = true
        } else if (c === '$' && s[i + 1] === '(') {
            endCommand()
            out.push({ open: true })
            i += 2
        } else if (c === '(') {
            endCommand()
            out.push({ open: true })
            i += 1
        } else if (c === ')') {
            endCommand()
            skipNext = false
            out.push({ close: true })
            i += 1
        } else if (c === ';' || c === '|' || c === '&' || c === '`') {
            endCommand()
            i += s[i + 1] === c ? 2 : 1
        } else {
            word = (word ?? '') + c
            i += 1
        }
    }
    endCommand()
    return out
}

/** Options whose value is a pattern, not a file. */
const PATTERN_OPTIONS = new Set([
    '-name',
    '-iname',
    '-path',
    '-ipath',
    '-regex',
    '-e',
    '--regexp',
    '--include',
    '--exclude',
    '-g',
    '--glob',
])

/** Words before a command's head that are not the command: shell keywords, and runners of another command. */
const SHELL_PREFIXES = new Set([
    'if',
    'then',
    'elif',
    'else',
    'do',
    'while',
    'until',
    '!',
    '{',
    '}',
    'env',
    'time',
    'nice',
    'exec',
])

/**
 * The gate a simple command runs, if any, read from its head: past variable assignments, shell keywords (`if`,
 * `do`, `!`), `env`, `time`, `nice`, `timeout` and its options, npx's options, and pnpm's own (`--filter <x>`, `-C <dir>`,
 * `-r`); a bin may be named bare, by `pnpm` or `pnpm exec`, by `npx`, or by its path. So `cat vitest.config.ts` or a
 * `grep` for `knip` in a log is no run.
 * @param {string[]} words
 * @returns {string | null}
 */
export function gateOfWords(words) {
    let w = words.slice()
    const assignment = /^[A-Za-z_]\w*=/
    for (;;) {
        if (w.length && assignment.test(w[0])) w = w.slice(1)
        else if (SHELL_PREFIXES.has(w[0])) w = w.slice(1)
        else if (w[0] === 'timeout') {
            w = w.slice(1)
            while (w[0]?.startsWith('-')) w = w.slice(w[0] === '-s' || w[0] === '-k' ? 2 : 1)
            w = w.slice(1)
        } else break
    }
    let script = false
    if (w[0] === 'pnpm' || w[0] === 'npm' || w[0] === 'yarn') {
        script = true
        w = w.slice(1)
        while (w.length && w[0].startsWith('-')) {
            w = w.slice(['--filter', '-F', '-C', '--dir'].includes(w[0]) ? 2 : 1)
        }
        if (w[0] === 'run' || w[0] === 'run-script') w = w.slice(1)
        else if (w[0] === 'exec' || w[0] === 'dlx') {
            script = false
            w = w.slice(1)
        }
    } else if (w[0] === 'npx') {
        w = w.slice(1)
        while (w[0]?.startsWith('-')) w = w.slice(1)
    }
    // a bin named by its path (`./node_modules/.bin/vitest`) is the bin
    const head = script ? (w[0] ?? '') : path.basename(w[0] ?? '')
    if (script && Object.hasOwn(GATE_SCRIPTS, head)) return GATE_SCRIPTS[head]
    // a bin, run directly, by `pnpm exec`, `npx`, or by pnpm itself, which runs a bin no script names
    if (head === 'vitest') return 'test:unit'
    if (head === 'playwright' && w[1] === 'test') return 'test:e2e'
    if (head === 'tsc') return 'typecheck'
    if (head === 'eslint') return 'lint'
    if (head === 'knip') return 'knip'
    if (head === 'sssb' && /^(?:doctor|check-[\w-]+|ci)$/.test(w[1] ?? '')) return 'sssb'
    return null
}

/**
 * What one shell command does that the tally counts: the gates it runs (in order), the paths it names that look like
 * files (a dot in their last segment), each resolved against the directory the command is in at that point, and the
 * directory it ends in. A `cd` moves the directory, a subshell keeps its own, and the directory at the end carries to
 * the next command, as an agent's shell does (`tallyTranscript` drops it for a command sent to the background, and
 * follows Claude Code where it says it put the shell back). A `cd` to a directory it cannot know (`cd "$X"`, `cd ~`)
 * leaves relative paths unread until the next absolute `cd`. A heuristic: it reads `cat a.ts`, `sed -n 1,20p a.ts` and `grep x a.ts`
 * alike, and a word that only looks like a file (an `echo`'s) counts too; a heredoc's body never does.
 * @param {string} command
 * @param {string} cwd
 */
export function readCommand(command, cwd) {
    const gates = []
    const paths = new Set()
    /** @type {(string | null)[]} null: a directory the reader cannot know (a `cd "$X"`) */
    const dirs = [cwd]
    /** @type {Map<string, string>} the call's own variables, `X=value` and `export X=value` */
    const vars = new Map()
    const expand = (word) =>
        word.replace(/\$\{(\w+)\}|\$(\w+)/g, (all, braced, bare) => vars.get(braced ?? bare) ?? all)
    let lastIsGate = false
    for (const item of shellCommands(command)) {
        if ('open' in item) dirs.push(dirs[dirs.length - 1])
        else if ('close' in item) {
            if (dirs.length > 1) dirs.pop()
        } else {
            let words = item.words.map(expand)
            while (words.length && SHELL_PREFIXES.has(words[0]) && words[0] !== 'env' && words[0] !== 'exec') {
                words = words.slice(1)
            }
            if (words[0] === 'export') words = words.slice(1)
            const assignment = /^([A-Za-z_]\w*)=(.*)$/s
            if (words.length && words.every((w) => assignment.test(w))) {
                for (const w of words) {
                    const [, name, value] = assignment.exec(w) ?? []
                    vars.set(name, value)
                }
                lastIsGate = false
                continue
            }
            const dir = dirs[dirs.length - 1]
            if (words[0] === 'cd' || words[0] === 'pushd') {
                const target = words[1]
                if (target === undefined || target === '-' || /[$`]|^~/.test(target)) dirs[dirs.length - 1] = null
                else
                    dirs[dirs.length - 1] =
                        dir === null && !path.isAbsolute(target) ? null : path.resolve(dir ?? '/', target)
                lastIsGate = false
                continue
            }
            const gate = gateOfWords(words)
            lastIsGate = gate !== null
            if (gate) gates.push({ gate, command: words.join(' ') })
            for (const [n, token] of words.entries()) {
                // a pattern after `find -name` or `grep -e` names no file
                if (n === 0 || PATTERN_OPTIONS.has(words[n - 1])) continue
                if (token.startsWith('-') || token.includes('://') || /[*?$\s`]/.test(token)) continue
                const last = token.split('/').pop() ?? ''
                if (!/^[^.].*\.[A-Za-z0-9]+$/.test(last)) continue
                if (dir === null && !path.isAbsolute(token)) continue
                paths.add(path.resolve(dir ?? '/', token))
            }
        }
    }
    // the exit code is the last command's: it speaks for a gate only when the gate came last, unpiped
    return { gates, paths: [...paths], cwd: dirs[0], exitIsGates: lastIsGate }
}

/**
 * A root and the other spellings of it a transcript may use: its real path, and on macOS `/tmp/...` for
 * `/private/tmp/...` and the reverse.
 * @param {string} root
 */
function spellings(root) {
    const forms = new Set([root])
    try {
        forms.add(realpathSync(root))
    } catch {
        // a root that is not on this machine is matched as given
    }
    for (const form of [...forms]) {
        if (form.startsWith('/private/')) forms.add(form.slice('/private'.length))
        else if (/^\/(?:tmp|var|etc)\//.test(form)) forms.add('/private' + form)
    }
    return [...forms]
}

/**
 * @param {string} text the transcript, one JSON event per line
 * @param {{ workspace: string, sssb: string }} roots absolute paths
 */
export function tallyTranscript(text, roots) {
    const workspace = path.resolve(roots.workspace)
    const sssb = path.resolve(roots.sssb)
    const sssbForms = spellings(sssb)
    const inside = (file, root) => file === root || file.startsWith(root + path.sep)
    // the directory an agent's shell is in, which carries from one command to the next
    /** @type {string | null} */
    let shellDir = workspace
    /** @type {Map<string, { gate: string, startedAt: number | null, command: string, background: boolean, exitIsGates: boolean }>} */
    const pending = new Map()
    const sssbFiles = new Set()
    const kitFiles = new Set()
    let apiIndexReads = 0
    /** @type {{ gate: string, command: string, seconds: number | null, failed: boolean | null }[]} */
    const gateRuns = []
    const pluginCommands = []
    let run = null

    const noteFile = (file) => {
        const root = sssbForms.find((form) => inside(file, form))
        if (root) sssbFiles.add(path.relative(root, file))
        else if (API_INDEX.test(file)) apiIndexReads += 1
        else if (KIT_FILE.test(file)) kitFiles.add(file.slice(file.lastIndexOf('/@sssb/') + 1))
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
                    noteFile(path.resolve(shellDir ?? workspace, input.file_path))
                } else if (part.name === 'Bash' && typeof input.command === 'string') {
                    const read = readCommand(input.command, shellDir)
                    // a command sent to the background changes no directory of the agent's shell
                    if (input.run_in_background !== true) shellDir = read.cwd
                    for (const file of read.paths) noteFile(file)
                    if (read.gates.length) {
                        // one tool call is one run: its gates share its time and its verdict
                        pending.set(part.id, {
                            gate: read.gates.map((g) => g.gate).join('+'),
                            startedAt: at,
                            command: read.gates.map((g) => g.command).join(' && '),
                            background: input.run_in_background === true,
                            exitIsGates: read.exitIsGates,
                        })
                    }
                } else if (
                    part.name === 'Skill' &&
                    typeof input.skill === 'string' &&
                    input.skill.startsWith('sssb:')
                ) {
                    pluginCommands.push(input.skill)
                }
            } else if (event.type === 'user' && part?.type === 'tool_result') {
                const body = Array.isArray(part.content)
                    ? part.content.map((c) => (typeof c?.text === 'string' ? c.text : '')).join('\n')
                    : String(part.content ?? '')
                // Claude Code says when it put the shell back where it was
                const reset = /Shell cwd was reset to (\S+)/.exec(body)
                if (reset) shellDir = reset[1]
                const started = pending.get(part.tool_use_id)
                if (!started) continue
                pending.delete(part.tool_use_id)
                // a run sent to the background answers at once: its time and outcome are in its own output, not here
                const background = started.background || BACKGROUND_ANSWER.test(body)
                gateRuns.push({
                    gate: started.gate,
                    command: started.command.slice(0, 160),
                    seconds:
                        background || at === null || started.startedAt === null
                            ? null
                            : Math.round(at - started.startedAt),
                    failed: background
                        ? null
                        : FAILED_OUTPUT.test(body) ||
                          (started.exitIsGates && (part.is_error === true || /^Exit code [1-9]/m.test(body))),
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
