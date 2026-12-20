import { describe, expect, it } from 'vitest'
import { formatTally, gateOf, main, pathsInCommand, tallyTranscript } from '../../scripts/probe-tally.mjs'

/**
 * The measured half of an adoption probe's tally (safeinsights/sssb#863): what an adopter agent read outside its
 * workspace, which gates it ran and how they ended, read from its stream-json transcript rather than its own log.
 */
const roots = { workspace: '/scratch/fieldlog', sssb: '/scratch/sssb-repo' }

let nextId = 0
const use = (name: string, input: Record<string, unknown>, receivedAt?: number) => {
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
            use('Read', { file_path: '/scratch/sssb-repo/apps/showcase/src/domain/db/tickets.ts' }).line,
            use('Read', { file_path: '/scratch/sssb-repo/apps/showcase/src/domain/db/tickets.ts' }).line,
            use('Read', { file_path: 'node_modules/@sssb/kit/src/db/keyset.ts' }).line,
            use('Read', {
                file_path:
                    '/scratch/fieldlog/node_modules/.pnpm/@sssb+kit@file+..+tarballs/node_modules/@sssb/kit/src/db/jobs.ts',
            }).line,
            use('Read', { file_path: 'node_modules/@sssb/kit/dist/api-index.md' }).line,
            use('Bash', { command: 'sed -n 1,80p apps/fieldlog/node_modules/@sssb/kit/src/core/roles.ts | head' }).line,
            use('Read', { file_path: 'apps/fieldlog/src/app-config/jobs.ts' }).line,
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
        const verify = use('Bash', { command: 'pnpm verify 2>&1 | tail -40' }, 100)
        const lint = use('Bash', { command: 'pnpm lint:fix' }, 300)
        const ls = use('Bash', { command: 'ls apps' }, 400)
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
            { gate: 'verify', command: 'pnpm verify 2>&1 | tail -40', seconds: 180, failed: true },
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
            use('Skill', { skill: 'sssb:new-webhook-event' }).line,
            use('Skill', { skill: 'other:thing' }).line,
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

    it('reads neither a gate nor a path out of a heredoc, follows `cd`, and leaves a background run’s outcome open', () => {
        const log = use('Bash', {
            command:
                "cd /scratch/fieldlog && cat >> .probe-friction.md <<'EOF'\n### F1: pnpm verify failed on src/x.ts\nEOF\ncd ../sssb-repo && sed -n 1,20p docs/adopting.md",
        })
        const bg = use('Bash', { command: 'pnpm verify > verify.log 2>&1', run_in_background: true }, 10)
        const lines = [
            log.line,
            result(log.id, '', false),
            bg.line,
            result(bg.id, 'Command running in background with ID: b1', false, 10.2),
        ]
        const tally = tallyTranscript(lines.join('\n'), roots)
        expect(tally.sssbFiles).toEqual(['docs/adopting.md'])
        expect(tally.gateRuns).toEqual([
            { gate: 'verify', command: 'pnpm verify > verify.log 2>&1', seconds: null, failed: null },
        ])
        expect(tally.gateFailures).toBe(0)
        expect(tally.gateUnknown).toBe(1)
    })

    it('takes a gate only from a command’s head, and a failure from its output when a pipe hid the exit code', () => {
        expect(gateOf('cat vitest.config.ts')).toBeUndefined()
        expect(gateOf('grep -n "^\\[knip\\]" verify.log')).toBeUndefined()
        expect(gateOf('cd apps/x && FOO=1 time pnpm exec vitest run src')?.[0]).toBe('test:unit')
        expect(gateOf('(cd apps/x && timeout 400 npx tsc --noEmit -p .)')?.[0]).toBe('typecheck')
        expect(gateOf('pnpm test:contract')?.[0]).toBe('test:contract')
        const piped = use('Bash', { command: 'pnpm typecheck 2>&1 | tail -20' })
        const tally = tallyTranscript(
            [piped.line, result(piped.id, "src/a.ts(3,1): error TS2304: Cannot find name 'x'.", false)].join('\n'),
            roots,
        )
        expect(tally.gateRuns.map((g) => g.failed)).toEqual([true])
    })

    it('reads file paths out of a shell command, never a flag, a URL or a bare word', () => {
        expect(
            pathsInCommand(
                "grep -n 'x' src/a.ts ../sssb-repo/docs/b.md --include=*.ts https://example.com/c.js echo",
                '/w',
            ),
        ).toEqual(['/w/src/a.ts', '/sssb-repo/docs/b.md'])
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
