// @vitest-environment node
import { createHash, randomBytes } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { makeTestTmpDir } from '../testing/tmp-dir'
import type { AuthUser, MemberStanding } from '../ports/auth'
import { SecondFactorStepUpError } from '../ports/errors'

// The command-line login's whole loop, through the two handlers as an app mounts them, over the fake database (the
// fixture seam's world: tenant `harbor`, its org `depot`), with the auth port's session, standing and second-factor
// coverage stubbed: the approval from a session, the redirect it answers, the trade a CLI makes, and the token at work.
const tmp = makeTestTmpDir('app-cli-login-')
beforeAll(() => {
    process.env['APP_DATA_DIR'] = tmp
})
afterAll(() => {
    delete process.env['APP_DATA_DIR']
})

const h = vi.hoisted(() => ({
    user: null as AuthUser | null,
    covers: false,
    stepUp: null as Error | null,
    member: { role: 'member', restricted: false } as MemberStanding | null,
    /** Run while the trade asks whether the person is still a member: the app's change landing mid-trade. */
    duringGetMember: null as (() => Promise<unknown>) | null,
}))
vi.mock('../adapters/index', async () => ({
    db: (await import('../adapters/fake/db')).fakeDb,
    auth: {
        requireUser: () => Promise.resolve(h.user),
        getMember: async () => {
            await h.duringGetMember?.()
            return h.member
        },
        listMembers: () => Promise.resolve([]),
        secondFactorCoversPerson: () => Promise.resolve(h.covers),
    },
}))
vi.mock('./second-factor', () => ({
    requireRecentSecondFactor: () => {
        if (h.stepUp) throw h.stepUp
    },
}))

/** The identity seam's `personalTokens`, the deployment's cap: undefined declares none. */
const capSeam = vi.hoisted(() => ({ value: undefined as unknown }))
vi.mock('@sssb/app-config/identity', async (original) => ({
    ...(await original<Record<string, unknown>>()),
    get personalTokens() {
        return capSeam.value
    },
}))

const { approveCliLoginPOST, cliLoginTokenPOST } = await import('./cli-login-handlers')
const { requirePersonCaller } = await import('./person-caller')
const { personalTokens, listOwnPersonalTokens, revokePersonalTokensIn } = await import('./personal-tokens')
const { fakeDb } = await import('../adapters/fake/db')
const { tenantIdForSlug } = await import('../db/tenant-lookup')

const REDIRECT = 'http://127.0.0.1:53682/callback'
let n = 0
let harbor = ''

beforeEach(async () => {
    harbor = (await tenantIdForSlug(fakeDb, 'harbor'))!
    h.user = {
        id: `cli-person-${++n}`,
        name: 'Cy Rigger',
        email: 'cy.rigger@example.test',
        emailVerified: true,
        role: 'member',
        locale: 'en',
        tenantSlug: 'harbor',
        orgSlug: 'depot',
        restricted: false,
    }
    h.covers = false
    h.stepUp = null
    h.member = { role: 'member', restricted: false } as MemberStanding
    h.duringGetMember = null
    capSeam.value = undefined
})

/** An app's change that takes away a role of its own: `revokePersonalTokensIn` on its transaction, committed. */
function appRevokes(personId: string): Promise<number> {
    return fakeDb.withTenant(harbor, (trx) =>
        revokePersonalTokensIn(fakeDb, trx, { personId, code: 'role-removed', by: { actorUserId: 'app-admin' } }),
    )
}

/** A CLI's PKCE pair. */
function pkce(): { verifier: string; challenge: string } {
    const verifier = randomBytes(32).toString('base64url')
    return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') }
}

function post(handler: (request: Request) => Promise<Response>, path: string, body: unknown, headers = {}) {
    return handler(
        new Request(`http://localhost${path}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', ...headers },
            body: JSON.stringify(body),
        }),
    )
}

async function approve(over: Record<string, unknown> = {}) {
    const { verifier, challenge } = pkce()
    const response = await post(approveCliLoginPOST, '/api/cli-login/approve', {
        redirectUri: REDIRECT,
        codeChallenge: challenge,
        state: 'st4te',
        label: 'laptop',
        expiresInDays: 30,
        ...over,
    })
    return { response, verifier }
}

async function approved(): Promise<{ code: string; verifier: string }> {
    const { response, verifier } = await approve()
    expect(response.status).toBe(200)
    const { redirectTo } = (await response.json()) as { redirectTo: string }
    const url = new URL(redirectTo)
    expect(`${url.origin}${url.pathname}`).toBe(REDIRECT)
    expect(url.searchParams.get('state')).toBe('st4te')
    return { code: url.searchParams.get('code')!, verifier }
}

function trade(body: Record<string, unknown>) {
    return post(cliLoginTokenPOST, '/api/cli-login/token', body)
}

describe('the command-line login, end to end', () => {
    test('approve, trade, and the token acts as the person in their team', async () => {
        const { code, verifier } = await approved()
        expect(code).toMatch(/^sssb_clc_[0-9a-f]{32}_[0-9a-f]{64}$/)
        const response = await trade({ code, codeVerifier: verifier, redirectUri: REDIRECT })
        expect(response.status).toBe(200)
        expect(response.headers.get('cache-control')).toBe('no-store')
        const { token, row } = (await response.json()) as { token: string; row: { label: string; expiresAt: string } }
        expect(row.label).toBe('laptop')
        expect(Math.round((Date.parse(row.expiresAt) - Date.now()) / 86_400_000)).toBe(30)
        const caller = await requirePersonCaller(
            new Request('http://localhost/api/dockets', { headers: { 'x-sssb-token': token } }),
            personalTokens,
        )
        expect(caller.actor).toMatchObject({ userId: h.user!.id, credential: { kind: 'api-token' } })
        const audit = await fakeDb
            .getDb()
            .selectFrom('audit_events')
            .select(['action', 'detail'])
            .where('actor_user_id', '=', h.user!.id)
            .orderBy('at')
            .execute()
        expect(audit.map((r) => r.action)).toEqual(['cli-login.approved', 'personal-token.created'])
        expect(audit[1]!.detail).toMatchObject({ via: 'cli-login' })
    })

    test('the token carries whether the approving session had passed a second factor (safeinsights/sssb#985)', async () => {
        const marks: boolean[] = []
        const plain = h.user!
        const enrolled = { factors: ['authenticator' as const], backupCodes: false }
        for (const user of [
            plain,
            // A check the provider counts that is no factor of theirs (an emailed code for a new device): no mark.
            { ...plain, sessionSecondFactor: { ageMinutes: 1 } },
            { ...plain, secondFactor: enrolled, sessionSecondFactor: { ageMinutes: 1 } },
        ]) {
            h.user = user
            const { code, verifier } = await approved()
            const response = await trade({ code, codeVerifier: verifier, redirectUri: REDIRECT })
            const { row } = (await response.json()) as { row: { id: string } }
            const stored = await fakeDb
                .getDb()
                .selectFrom('personal_tokens')
                .select('second_factor')
                .where('id', '=', row.id)
                .executeTakeFirstOrThrow()
            marks.push(stored.second_factor)
        }
        expect(marks).toEqual([false, false, true])
    })

    test("the trade applies the deployment's cap, under either policy (safeinsights/sssb#1075)", async () => {
        capSeam.value = { maxLivePerPerson: 1 }
        const first = await approved()
        expect((await trade({ code: first.code, codeVerifier: first.verifier, redirectUri: REDIRECT })).status).toBe(
            200,
        )
        const refused = await approved()
        const response = await trade({ code: refused.code, codeVerifier: refused.verifier, redirectUri: REDIRECT })
        expect(response.status).toBe(409)
        expect(await response.json()).toEqual({ error: 'too-many' })
        capSeam.value = { maxLivePerPerson: 1, onCap: 'revoke-least-recently-used' }
        const replacing = await approved()
        const ok = await trade({ code: replacing.code, codeVerifier: replacing.verifier, redirectUri: REDIRECT })
        expect(ok.status).toBe(200)
        const listed = await listOwnPersonalTokens(harbor, h.user!.id)
        expect(listed.map((t) => t.revokedReason)).toEqual([null, 'cap'])
    })

    test('a code trades once', async () => {
        const { code, verifier } = await approved()
        expect((await trade({ code, codeVerifier: verifier, redirectUri: REDIRECT })).status).toBe(200)
        const again = await trade({ code, codeVerifier: verifier, redirectUri: REDIRECT })
        expect(again.status).toBe(400)
        expect(await again.json()).toEqual({ error: 'invalid-grant' })
    })

    test('a wrong verifier or redirect fails the trade, and spends the code', async () => {
        for (const wrong of [{ codeVerifier: pkce().verifier }, { redirectUri: 'http://127.0.0.1:53683/callback' }]) {
            const { code, verifier } = await approved()
            const bad = await trade({ code, codeVerifier: verifier, redirectUri: REDIRECT, ...wrong })
            expect(bad.status).toBe(400)
            expect((await trade({ code, codeVerifier: verifier, redirectUri: REDIRECT })).status).toBe(400)
        }
        expect(await listOwnPersonalTokens(harbor, h.user!.id)).toEqual([])
    })

    test('a person removed from the team after approving gets nothing for the code', async () => {
        const { code, verifier } = await approved()
        h.member = null
        expect((await trade({ code, codeVerifier: verifier, redirectUri: REDIRECT })).status).toBe(400)
        expect(await listOwnPersonalTokens(harbor, h.user!.id)).toEqual([])
    })

    test("an app's revocation after the approval leaves the code nothing to trade for (safeinsights/sssb#1124)", async () => {
        const { code, verifier } = await approved()
        expect(await appRevokes(h.user!.id)).toBe(0)
        const response = await trade({ code, codeVerifier: verifier, redirectUri: REDIRECT })
        expect(response.status).toBe(400)
        expect(await response.json()).toEqual({ error: 'invalid-grant' })
        expect(await listOwnPersonalTokens(harbor, h.user!.id)).toEqual([])
    })

    test("an app's revocation landing while the trade checks the person makes no token (safeinsights/sssb#1124)", async () => {
        const { code, verifier } = await approved()
        h.duringGetMember = () => appRevokes(h.user!.id)
        expect((await trade({ code, codeVerifier: verifier, redirectUri: REDIRECT })).status).toBe(400)
        expect(await listOwnPersonalTokens(harbor, h.user!.id)).toEqual([])
        // an approval after it is the person's new one, and trades
        h.duringGetMember = null
        const later = await approved()
        expect((await trade({ code: later.code, codeVerifier: later.verifier, redirectUri: REDIRECT })).status).toBe(
            200,
        )
    })

    test('anything that is not a code is the same 400', async () => {
        const { code, verifier } = await approved()
        const otherTenant = code.replace(harbor.replaceAll('-', ''), 'f'.repeat(32))
        for (const body of [
            { code: 'nope', codeVerifier: verifier, redirectUri: REDIRECT },
            { code: otherTenant, codeVerifier: verifier, redirectUri: REDIRECT },
            { code, codeVerifier: 'short', redirectUri: REDIRECT },
            { code, codeVerifier: verifier, redirectUri: 'https://evil.test/cb' },
            { code: 7, codeVerifier: verifier, redirectUri: REDIRECT },
            {},
        ]) {
            const response = await trade(body)
            expect(response.status).toBe(400)
            expect(await response.json()).toEqual({ error: 'invalid-grant' })
        }
        // None of those spent the real code, since none named it with a well-formed verifier and redirect.
        expect((await trade({ code, codeVerifier: verifier, redirectUri: REDIRECT })).status).toBe(200)
    })
})

describe('the approval', () => {
    test('refuses a redirect that is not a loopback one, and stores nothing', async () => {
        for (const redirectUri of [
            'https://127.0.0.1:1/cb',
            'http://localhost:1/cb',
            'http://evil.test:1/cb',
            'http://127.0.0.1/cb',
            'http://127.0.0.1:1/cb?x=1',
            'http://user@127.0.0.1:1/cb',
            'http://127.0.0.1:65536/cb',
        ]) {
            const { response } = await approve({ redirectUri })
            expect(`${redirectUri} ${response.status}`).toBe(`${redirectUri} 400`)
            expect(await response.json()).toEqual({ error: 'invalid-request' })
        }
        const stored = await fakeDb
            .getDb()
            .selectFrom('cli_login_codes')
            .select('id')
            .where('user_id', '=', h.user!.id)
            .execute()
        expect(stored).toEqual([])
    })

    test('refuses a malformed challenge or state, a bad label and a bad expiry', async () => {
        expect(await (await approve({ codeChallenge: 'x' })).response.json()).toEqual({ error: 'invalid-request' })
        expect(await (await approve({ state: 'a b' })).response.json()).toEqual({ error: 'invalid-request' })
        expect(await (await approve({ label: '  ' })).response.json()).toEqual({ error: 'invalid-label' })
        expect(await (await approve({ expiresInDays: 0 })).response.json()).toEqual({ error: 'invalid-expiry' })
        expect(await (await approve({ expiresInDays: '30' })).response.json()).toEqual({ error: 'invalid-expiry' })
        expect((await approve({ expiresInDays: null })).response.status).toBe(200)
    })

    test('asks for a recent second factor where the deployment requires one, before storing a code', async () => {
        h.covers = true
        h.stepUp = new SecondFactorStepUpError(10, false)
        const { response } = await approve()
        expect(response.status).toBe(403)
        const stored = await fakeDb
            .getDb()
            .selectFrom('cli_login_codes')
            .select('id')
            .where('user_id', '=', h.user!.id)
            .execute()
        expect(stored).toEqual([])
    })

    test("refuses past the day's approvals in the team, counted from the audit trail", async () => {
        const { orgIdForSlug } = await import('../db/org-lookup')
        const depot = (await orgIdForSlug(fakeDb, harbor, 'depot'))!
        await fakeDb
            .getDb()
            .insertInto('audit_events')
            .values(
                Array.from({ length: 50 }, () => ({
                    tenant_id: harbor,
                    org_id: depot,
                    actor_user_id: h.user!.id,
                    action: 'cli-login.approved',
                    subject_type: 'PersonalToken',
                })),
            )
            .execute()
        const { response } = await approve()
        expect(response.status).toBe(409)
        expect(await response.json()).toEqual({ error: 'too-many' })
    })

    test('a person in no team approves nothing', async () => {
        h.user = { ...h.user!, orgSlug: '' }
        expect((await approve()).response.status).toBe(404)
    })

    test('another site cannot post an approval', async () => {
        const { challenge } = pkce()
        const response = await post(
            approveCliLoginPOST,
            '/api/cli-login/approve',
            { redirectUri: REDIRECT, codeChallenge: challenge, state: 's', label: 'x', expiresInDays: 30 },
            { 'sec-fetch-site': 'cross-site' },
        )
        expect(response.status).toBe(403)
    })
})
