import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { makeTestTmpDir } from '../support/tmp-dir'
import { run } from '../../packages/tools/src/commands/clear-second-factor-records.js'

const KEY = 'sssbSecondFactorsSeen'
type FakeUser = { id: string; email: string; private_metadata: Record<string, unknown> }
type Call = { method: string; url: string; body?: string }

const withKey = (n: number): FakeUser => ({
    id: `user_k${n}`,
    email: `keyed${n}@example.com`,
    private_metadata: { [KEY]: { at: 1_700_000_000_000, factors: 'totp,backup_code' }, other: 'keep' },
})
const without = (n: number): FakeUser => ({
    id: `user_p${n}`,
    email: `plain${n}@example.com`,
    private_metadata: { otherProduct: { x: 1 } },
})
const jsonRes = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), { status, headers })

/** Serves `users` by offset/limit, and answers PATCHes with `patch`. `lists` can intercept a listing call. */
function harness(
    users: FakeUser[],
    opts: {
        patch?: (id: string, n: number) => Response
        list?: (offset: number, n: number) => Response | undefined
    } = {},
) {
    const calls: Call[] = []
    const sleeps: number[] = []
    const out: string[] = []
    const err: string[] = []
    let listCalls = 0
    const singles: string[] = []
    const fetchFake = async (input: RequestInfo | URL, init: RequestInit = {}) => {
        const url = String(input)
        const method = init.method ?? 'GET'
        calls.push({ method, url, body: init.body as string | undefined })
        expect((init.headers as Record<string, string>).Authorization).toBe('Bearer sk_test_secret')
        if (method === 'PATCH') {
            const id = decodeURIComponent(url.split('/users/')[1]!.split('/')[0]!)
            return opts.patch ? opts.patch(id, calls.length) : jsonRes({ id })
        }
        const single = /\/v1\/users\/([^/?]+)$/.exec(url)
        if (single) {
            const id = decodeURIComponent(single[1]!)
            singles.push(id)
            const found = users.find((x) => x.id === id)
            return found ? jsonRes(found) : jsonRes({ errors: [] }, 404)
        }
        const u = new URL(url)
        const offset = Number(u.searchParams.get('offset'))
        const limit = Number(u.searchParams.get('limit'))
        expect(u.searchParams.get('order_by')).toBe('+created_at')
        const custom = opts.list?.(offset, ++listCalls)
        if (custom) return custom
        return jsonRes(users.slice(offset, offset + limit))
    }
    const go = (
        args: string[],
        env: Record<string, string | undefined> = { CLERK_SECRET_KEY: 'sk_test_secret' },
        files: Record<string, string> = {},
    ) =>
        run(args, {
            readFile: (f: string) => files[f] ?? '',
            fetch: fetchFake,
            env,
            stdout: (l: string) => out.push(l),
            stderr: (l: string) => err.push(l),
            sleep: async (ms: number) => void sleeps.push(ms),
            now: () => 0,
        }) as Promise<number>
    return { go, calls, sleeps, out, err, singles }
}

const patches = (calls: Call[]) => calls.filter((c) => c.method === 'PATCH')
const BASE = ['--api-url', 'http://localhost:9', '--page-size', '2']
const ARGS = [...BASE, '--all-users']
const mixed = () => [withKey(1), without(1), withKey(2), without(2), withKey(3)]

describe('sssb clear-second-factor-records, named users', () => {
    it('reads only the named users, lists nothing, and treats a 404 as missing', async () => {
        const h = harness(mixed())
        const code = await h.go([...BASE, '--user', 'user_k1', '--user', 'user_p1', '--user', 'user_gone', '--apply'])
        expect(code).toBe(0)
        expect(h.singles).toEqual(['user_k1', 'user_p1', 'user_gone'])
        expect(h.calls.filter((c) => c.method === 'GET' && c.url.includes('/v1/users?'))).toEqual([])
        expect(patches(h.calls).map((c) => c.url)).toEqual(['http://localhost:9/v1/users/user_k1/metadata'])
        expect(h.out.some((l) => l.startsWith('missing') && l.includes('user_gone'))).toBe(true)
        expect(h.out.at(-1)).toBe(`summary: 2 users read, 1 with ${KEY}, 1 removed, 0 failed, 1 missing`)
    })

    it('a dry run on named users sends no PATCH', async () => {
        const h = harness(mixed())
        expect(await h.go([...BASE, '--user', 'user_k2'])).toBe(0)
        expect(patches(h.calls)).toEqual([])
        expect(h.out.some((l) => l.startsWith('would remove') && l.includes('user_k2'))).toBe(true)
    })

    it('a users file works, with blank lines and comments', async () => {
        const h = harness(mixed())
        const files = { 'ids.txt': '# first\nuser_k1\n\n  user_p2  # not ours\nuser_k3\n' }
        expect(await h.go([...BASE, '--users-file', 'ids.txt', '--apply'], undefined, files)).toBe(0)
        expect(h.singles).toEqual(['user_k1', 'user_p2', 'user_k3'])
        expect(patches(h.calls).length).toBe(2)
    })

    it('usage errors: no scope, targets with --all-users, --offset without --all-users; none fetch', async () => {
        const h = harness(mixed())
        await expect(h.go(BASE)).rejects.toThrow(/say which users/)
        await expect(h.go([...BASE, '--all-users', '--user', 'x'])).rejects.toThrow(/cannot be combined/)
        await expect(h.go([...BASE, '--user', 'x', '--offset', '2'])).rejects.toThrow(/only to --all-users/)
        expect(h.calls).toEqual([])
    })

    it('sends the secret key only to an https origin (http only on localhost), and says when it is not Clerk', async () => {
        const h = harness(mixed())
        for (const url of ['http://api.clerk.example', 'https://api.clerk.com/v1', 'https://u:p@api.clerk.com', 'nope'])
            await expect(h.go(['--api-url', url, '--user', 'x'])).rejects.toThrow(/--api-url/)
        expect(h.calls).toEqual([])
        await h.go(['--api-url', 'https://api.clerk.com/', '--user', 'user_k1'])
        expect(h.calls[0]?.url).toBe('https://api.clerk.com/v1/users/user_k1')
        expect(h.err.join('\n')).not.toContain('not Clerk')
        await h.go([...BASE, '--user', 'user_k1'])
        expect(h.err.join('\n')).toContain("not Clerk's own API")
    })
})

describe('sssb clear-second-factor-records --all-users', () => {
    it('a dry run lists to an empty page, says would remove, and sends no PATCH', async () => {
        const h = harness(mixed())
        expect(await h.go(ARGS)).toBe(0)
        expect(patches(h.calls)).toEqual([])
        expect(h.out.filter((l) => l.startsWith('would remove')).length).toBe(3)
        expect(h.out.join('\n')).toContain('DRY RUN')
        expect(h.out.join('\n')).toContain('development (sk_test_)')
        expect(h.out.at(-1)).toBe(`summary: 5 users read, 3 with ${KEY}, 3 would remove, 0 failed`)
        // 5 users at page size 2: pages of 2, 2, 1, then the empty one that ends it.
        expect(h.calls.length).toBe(4)
    })

    it('--apply patches exactly the users with the key, with exactly the one-key body', async () => {
        const h = harness(mixed())
        expect(await h.go([...ARGS, '--apply'])).toBe(0)
        expect(patches(h.calls).map((c) => c.url)).toEqual([
            'http://localhost:9/v1/users/user_k1/metadata',
            'http://localhost:9/v1/users/user_k2/metadata',
            'http://localhost:9/v1/users/user_k3/metadata',
        ])
        for (const c of patches(h.calls)) expect(c.body).toBe(`{"private_metadata":{"${KEY}":null}}`)
        expect(h.out.at(-1)).toBe(`summary: 5 users read, 3 with ${KEY}, 3 removed, 0 failed`)
    })

    it('a short page that is not the last does not end the run', async () => {
        const users = mixed()
        const h = harness(users, {
            list: (offset, n) => (n === 1 ? jsonRes(users.slice(0, 1)) : undefined),
        })
        // First call returns 1 user (short); the run goes on at offset 1 and reads the rest.
        expect(await h.go(ARGS)).toBe(0)
        expect(h.out.at(-1)).toContain('5 users read')
    })

    it('retries a 429 after Retry-After, and a 401 stops the run with exit 1', async () => {
        const users = mixed()
        const h = harness(users, {
            list: (_o, n) => (n === 1 ? jsonRes({}, 429, { 'retry-after': '7' }) : undefined),
        })
        expect(await h.go(ARGS)).toBe(0)
        expect(h.sleeps).toEqual([7000])

        const bad = harness(users, { list: () => jsonRes({}, 401) })
        expect(await bad.go([...ARGS, '--apply'])).toBe(1)
        expect(patches(bad.calls)).toEqual([])
        expect(bad.err.join('\n')).toContain('401')
    })

    it('a listing that keeps failing stops with the offset to resume from', async () => {
        const h = harness(mixed(), { list: (o) => (o >= 2 ? jsonRes({}, 503) : undefined) })
        expect(await h.go(ARGS)).toBe(1)
        expect(h.err.join('\n')).toContain('--offset 2')
    })

    it('a PATCH 422 marks that user failed, the run carries on, exit 1', async () => {
        const h = harness(mixed(), { patch: (id) => (id === 'user_k2' ? jsonRes({}, 422) : jsonRes({ id })) })
        expect(await h.go([...ARGS, '--apply'])).toBe(1)
        expect(patches(h.calls).length).toBe(3)
        expect(h.out.some((l) => l.startsWith('failed') && l.includes('user_k2'))).toBe(true)
        expect(h.out.at(-1)).toBe(`summary: 5 users read, 3 with ${KEY}, 2 removed, 1 failed`)
    })

    it('a user deleted before its PATCH is missing, not failed', async () => {
        const h = harness(mixed(), { patch: (id) => (id === 'user_k2' ? jsonRes({}, 404) : jsonRes({ id })) })
        expect(await h.go([...ARGS, '--apply'])).toBe(0)
        expect(h.out.at(-1)).toBe(`summary: 5 users read, 3 with ${KEY}, 2 removed, 0 failed, 1 missing`)
    })

    it('waits at most a minute for a Retry-After, and stops on a page that is not JSON with the offset', async () => {
        const slow = harness(mixed(), {
            list: (_o, n) => (n === 1 ? jsonRes({}, 429, { 'retry-after': '86400' }) : undefined),
        })
        expect(await slow.go(ARGS)).toBe(0)
        expect(slow.sleeps).toEqual([60_000])

        const garbled = harness(mixed(), { list: (o) => (o >= 2 ? new Response('<html>') : undefined) })
        expect(await garbled.go(ARGS)).toBe(1)
        expect(garbled.err.join('\n')).toContain('--offset 2')
        expect(garbled.out.at(-1)).toContain('run stopped early')
    })

    it('without CLERK_SECRET_KEY it fails before any fetch', async () => {
        const h = harness(mixed())
        await expect(h.go(ARGS, {})).rejects.toThrow(/CLERK_SECRET_KEY/)
        expect(h.calls).toEqual([])
    })

    it('never prints an email address, the key, or other metadata', async () => {
        const users = mixed()
        const h = harness(users)
        await h.go([...ARGS, '--apply'])
        const text = [...h.out, ...h.err].join('\n')
        for (const u of users) expect(text).not.toContain(u.email)
        expect(text).not.toContain('sk_test_secret')
        expect(text).not.toContain('otherProduct')
    })

    it('--log appends one JSON line per affected user and a summary', async () => {
        const dir = makeTestTmpDir('sssb-clear-sf-')
        const file = path.join(dir, 'run.jsonl')
        const h = harness(mixed())
        await h.go([...ARGS, '--apply', '--log', file])
        const lines = readFileSync(file, 'utf8')
            .trim()
            .split('\n')
            .map((l) => JSON.parse(l))
        expect(lines.length).toBe(4)
        expect(lines[0]).toMatchObject({ userId: 'user_k1', action: 'removed', factors: 'totp,backup_code' })
        expect(lines[3]).toMatchObject({ summary: true, apply: true, read: 5, withKey: 3, removed: 3, failed: 0 })
    })
})
