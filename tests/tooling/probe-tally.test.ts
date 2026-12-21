import { describe, expect, it } from 'vitest'
import {
    formatTally,
    gateOfWords,
    main,
    readCommand,
    shellCommands,
    tallyTranscript,
} from '../../scripts/probe-tally.mjs'

/**
 * The measured half of an adoption probe's tally (safeinsights/sssb#863): what an adopter agent read outside its
 * workspace, which gates it ran and how they ended, read from its stream-json transcript rather than its own log.
 */
const roots = { workspace: '/scratch/fieldlog', sssb: '/scratch/sssb-repo' }

let nextId = 0
const toolUse = (name: string, input: Record<string, unknown>, receivedAt?: number) => {
    const id = `toolu_${(nextId += 1)}`
    const event = { type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } }
    return { id, line: JSON.stringify(receivedAt === undefined ? event : { receivedAt, event }) }
}
const result = (id: string, text: string, isError: boolean, receivedAt?: number) => {
    const event = {
        type: 'user',
        message: { content: [{ type: 'tool_result', tool_use_id: id, content: text, is_error: isError }] },
    }
    return JSON.stringify(receivedAt === undefined ? event : { receivedAt, event })
}

describe('probe-tally', () => {
    it('counts files read in SSSB’s repository and in the kit, apart from the API index, once each', () => {
        const lines = [
            toolUse('Read', { file_path: '/scratch/sssb-repo/apps/showcase/src/domain/db/tickets.ts' }).line,
            toolUse('Read', { file_path: '/scratch/sssb-repo/apps/showcase/src/domain/db/tickets.ts' }).line,
            toolUse('Read', { file_path: 'node_modules/@sssb/kit/src/db/keyset.ts' }).line,
            toolUse('Read', {
                file_path:
                    '/scratch/fieldlog/node_modules/.pnpm/@sssb+kit@file+..+tarballs/node_modules/@sssb/kit/src/db/jobs.ts',
            }).line,
            toolUse('Read', { file_path: 'node_modules/@sssb/kit/dist/api-index.md' }).line,
            toolUse('Bash', { command: 'sed -n 1,80p apps/fieldlog/node_modules/@sssb/kit/src/core/roles.ts | head' })
                .line,
            toolUse('Read', { file_path: 'apps/fieldlog/src/app-config/jobs.ts' }).line,
        ]
        const tally = tallyTranscript(lines.join('\n'), roots)
        expect(tally.sssbFiles).toEqual(['apps/showcase/src/domain/db/tickets.ts'])
        expect(tally.kitFiles).toEqual([
            '@sssb/kit/src/core/roles.ts',
            '@sssb/kit/src/db/jobs.ts',
            '@sssb/kit/src/db/keyset.ts',
        ])
        expect(tally.apiIndexReads).toBe(1)
    })

    it('times each gate run from the stamped transcript and marks the failed ones', () => {
        const verify = toolUse('Bash', { command: 'pnpm verify 2>&1 | tail -40' }, 100)
        const lint = toolUse('Bash', { command: 'pnpm lint:fix' }, 300)
        const ls = toolUse('Bash', { command: 'ls apps' }, 400)
        const lines = [
            verify.line,
            result(verify.id, 'Exit code 1\nverify: typecheck failed', true, 280.4),
            lint.line,
            result(lint.id, 'done', false, 312),
            ls.line,
            result(ls.id, 'fieldlog', false, 401),
        ]
        const tally = tallyTranscript(lines.join('\n'), roots)
        expect(tally.gateRuns).toEqual([
            { gate: 'verify', command: 'pnpm verify', seconds: 180, failed: true },
            { gate: 'lint', command: 'pnpm lint:fix', seconds: 12, failed: false },
        ])
        expect(tally.gateFailures).toBe(1)
    })

    it('reads a session’s own transcript, whose lines carry an ISO timestamp', () => {
        const id = 'toolu_session'
        const lines = [
            JSON.stringify({
                type: 'assistant',
                timestamp: '2026-12-20T16:00:00.000Z',
                message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'pnpm typecheck' } }] },
            }),
            JSON.stringify({
                type: 'user',
                timestamp: '2026-12-20T16:00:42.500Z',
                message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'ok', is_error: false }] },
            }),
        ]
        expect(tallyTranscript(lines.join('\n'), roots).gateRuns).toEqual([
            { gate: 'typecheck', command: 'pnpm typecheck', seconds: 43, failed: false },
        ])
    })

    it('records the plugin commands used and the run’s own figures', () => {
        const lines = [
            toolUse('Skill', { skill: 'sssb:new-webhook-event' }).line,
            toolUse('Skill', { skill: 'other:thing' }).line,
            JSON.stringify({
                type: 'result',
                subtype: 'success',
                num_turns: 212,
                duration_ms: 4_020_000,
                total_cost_usd: 31.456,
            }),
        ]
        const tally = tallyTranscript(lines.join('\n'), roots)
        expect(tally.pluginCommands).toEqual(['sssb:new-webhook-event'])
        expect(tally.run).toEqual({ turns: 212, minutes: 67, costUsd: 31.46, outcome: 'success' })
        expect(formatTally(tally)).toContain('Plugin commands used: sssb:new-webhook-event')
    })

    it('reads neither a gate nor a path out of a heredoc, and leaves a background run’s outcome open', () => {
        const log = toolUse('Bash', {
            command:
                "cd /scratch/fieldlog && cat >> .git/probe-friction.md <<'EOF'\npnpm verify\ncat ../sssb-repo/docs/x.md\nEOF\ncd ../sssb-repo && sed -n 1,20p docs/adopting.md",
        })
        const bg = toolUse('Bash', { command: 'pnpm verify > verify.log 2>&1', run_in_background: true }, 10)
        const lines = [
            log.line,
            result(log.id, '', false),
            bg.line,
            result(bg.id, 'Command running in background with ID: b1', false, 10.2),
        ]
        const tally = tallyTranscript(lines.join('\n'), roots)
        expect(tally.sssbFiles).toEqual(['docs/adopting.md'])
        expect(tally.gateRuns).toEqual([{ gate: 'verify', command: 'pnpm verify', seconds: null, failed: null }])
        expect(tally.gateFailures).toBe(0)
        expect(tally.gateUnknown).toBe(1)
    })

    it('splits a command the way the shell does: quotes are text, a subshell keeps its own directory', () => {
        const words = (command: string) =>
            shellCommands(command).flatMap((item) => ('words' in item ? [item.words.join(' ')] : []))
        expect(words('git commit -m "feat: webhooks (pnpm verify green)"; grep -E "x|pnpm lint" log')).toEqual([
            'git commit -m feat: webhooks (pnpm verify green)',
            'grep -E x|pnpm lint log',
        ])
        expect(words('cat <<< "pnpm verify" && echo "a <<EOF b"\npnpm lint')).toEqual([
            'cat',
            'echo a <<EOF b',
            'pnpm lint',
        ])
        const read = readCommand(
            'cat "src/app/[locale]/(protected)/org/org-glue.tsx" && (cd ../sssb-repo && cat docs/adopting.md) && cat a.md',
            '/scratch/fieldlog',
        )
        expect(read.paths).toEqual([
            '/scratch/fieldlog/src/app/[locale]/(protected)/org/org-glue.tsx',
            '/scratch/sssb-repo/docs/adopting.md',
            '/scratch/fieldlog/a.md',
        ])
        expect(readCommand('cd apps/x && ls', '/w').cwd).toBe('/w/apps/x')
    })

    it('takes a gate only from a simple command’s head', () => {
        const gates = (command: string) => readCommand(command, '/w').gates.map((g) => g.gate)
        expect(gates('cat vitest.config.ts; grep -n "^\\[knip\\]" verify.log')).toEqual([])
        expect(gates('git commit -m "pnpm verify passes"')).toEqual([])
        expect(gates('cd apps/x && FOO="a b" time pnpm exec vitest run src')).toEqual(['test:unit'])
        expect(gates('(cd apps/x && timeout 400 npx tsc --noEmit -p .)')).toEqual(['typecheck'])
        expect(gates('env CI=1 pnpm --filter fieldlog -C apps/x test && npm run lint')).toEqual(['test:unit', 'lint'])
        expect(gates('pnpm vitest run; pnpm tsc; pnpm sssb doctor; pnpm exec playwright test a.spec.ts')).toEqual([
            'test:unit',
            'typecheck',
            'sssb',
            'test:e2e',
        ])
        expect(gateOfWords(['pnpm', 'test:contract'])).toBe('test:contract')
        expect(gateOfWords(['pnpm', 'install'])).toBeNull()
    })

    it('counts a call that runs several gates once, and reads each failure signal on its own', () => {
        const verdict = (body: string, isError: boolean) => {
            const call = toolUse('Bash', { command: 'pnpm typecheck && pnpm lint 2>&1 | tail -20' })
            return tallyTranscript([call.line, result(call.id, body, isError)].join('\n'), roots).gateRuns
        }
        expect(verdict('ok', false)).toEqual([
            { gate: 'typecheck+lint', command: 'pnpm typecheck && pnpm lint', seconds: null, failed: false },
        ])
        for (const [body, isError] of [
            ['ok', true],
            ['Exit code 2\n', false],
            ['ELIFECYCLE  Command failed', false],
            ["src/a.ts(3,1): error TS2304: Cannot find name 'x'.", false],
            ['/bin/bash: line 3: timeout: command not found', false],
        ] as const) {
            expect(verdict(body, isError)[0].failed, body).toBe(true)
        }
        expect(verdict('server log: worker running in background', false)[0].failed).toBe(false)
    })

    it('carries the shell’s directory between commands, and matches either spelling of a temporary root', () => {
        const first = toolUse('Bash', { command: 'cd /private/tmp/p/sssb-repo' }).line
        const second = toolUse('Bash', { command: 'cat docs/a.md' }).line
        const third = toolUse('Read', { file_path: '/tmp/p/sssb-repo/docs/b.md' }).line
        const kitDependency = toolUse('Read', {
            file_path: '/w/node_modules/.pnpm/@sssb+kit@0.37.0_react@19/node_modules/kysely/dist/index.d.ts',
        }).line
        const tally = tallyTranscript([first, second, third, kitDependency].join('\n'), {
            workspace: '/w',
            sssb: '/private/tmp/p/sssb-repo',
        })
        expect(tally.sssbFiles).toEqual(['docs/a.md', 'docs/b.md'])
        expect(tally.kitFiles).toEqual([])
    })

    it('skips lines that are not JSON, and says when a run never finished', () => {
        const tally = tallyTranscript('not json\n\n{"type":"system","subtype":"init"}', roots)
        expect(tally.run).toBeNull()
        expect(formatTally(tally)).toContain('no closing result event')
    })

    it('refuses to run without its arguments', () => {
        expect(main(['transcript.jsonl'], () => {})).toBe(2)
    })
})
