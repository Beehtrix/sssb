import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { makeTestTmpDir } from '../testing/tmp-dir'
import type { MemberStanding, Membership } from '../ports/auth'
import { AuthRequiredError } from '../ports/errors'

// The token service and its verifier against the fake database (the fixture seam's world: tenant `harbor`, its org
// `depot`; tenant `lakeside`), through `requirePersonCaller` as a route calls it, with the auth port's member standing
// stubbed so a case can take a person's standing away.
const tmp = makeTestTmpDir('app-personal-tokens-')
beforeAll(() => {
    process.env['APP_DATA_DIR'] = tmp
})
afterAll(() => {
    delete process.env['APP_DATA_DIR']
})

const standing: { member: MemberStanding | null; listed: Membership[] } = { member: null, listed: [] }
vi.mock('../adapters/index', async () => ({
    db: (await import('../adapters/fake/db')).fakeDb,
    auth: {
        requireUser: () => Promise.reject(new AuthRequiredError()),
        getMember: () => Promise.resolve(standing.member),
        listMembers: () => Promise.resolve(standing.listed),
    },
}))

const tokens = await import('./personal-tokens')
const { requirePersonCaller } = await import('./person-caller')
const { fakeDb } = await import('../adapters/fake/db')
const { tenantIdForSlug } = await import('../db/tenant-lookup')
const { orgIdForSlug } = await import('../db/org-lookup')
const { issuePersonalToken, personalTokens, PersonalTokenRefusedError } = tokens

let harbor = ''
let depot = ''
let lakeside = ''
let n = 0
/** A fresh person per case, so a case's tokens are its own. */
let who = ''

beforeEach(async () => {
    harbor = (await tenantIdForSlug(fakeDb, 'harbor'))!
    depot = (await orgIdForSlug(fakeDb, harbor, 'depot'))!
    lakeside = (await tenantIdForSlug(fakeDb, 'lakeside'))!
    standing.member = { role: 'member', restricted: false } as MemberStanding
    // The team's member list, as the identity provider gives it: someone else, never this case's person.
    standing.listed = [{ id: 'fixture-lead', name: null, email: 'lead@example.test', role: 'admin', status: 'active' }]
    who = `tok-person-${++n}`
})

const DAY = 86_400_000
const issue = (over: Partial<Parameters<typeof issuePersonalToken>[0]> = {}) =>
    issuePersonalToken({ tenantId: harbor, orgId: depot, userId: who, label: 'laptop', expiresAt: null, ...over })

function call(token: string | null): Request {
    return new Request('http://localhost/api/dockets', {
        headers: token === null ? {} : { [tokens.PERSONAL_TOKEN_HEADER]: token },
    })
}

async function refusal(work: () => Promise<unknown>): Promise<string> {
    try {
        await work()
        return 'issued'
    } catch (error) {
        return error instanceof PersonalTokenRefusedError ? error.code : String(error)
    }
}

describe('issuing a token', () => {
    test("returns the token once, in SSSB's format naming the tenant, and stores only its hash", async () => {
        const { token, row } = await issue()
        expect(token).toMatch(/^sssb_pat_[0-9a-f]{32}_[0-9a-f]{64}$/)
        expect(token.slice(9, 41)).toBe(harbor.replaceAll('-', ''))
        expect(row).toMatchObject({ orgId: depot, label: 'laptop', expiresAt: null, revokedAt: null })
        const stored = await fakeDb.getDb().selectFrom('personal_tokens').selectAll().where('id', '=', row.id).execute()
        expect(stored).toHaveLength(1)
        expect(JSON.stringify(stored)).not.toContain(token.slice(42))
        expect(stored[0]!.token_hash).toMatch(/^[0-9a-f]{64}$/)
        const audit = await fakeDb
            .getDb()
            .selectFrom('audit_events')
            .select(['action', 'actor_user_id', 'subject_type', 'detail'])
            .where('subject_id', '=', row.id)
            .execute()
        expect(audit).toEqual([
            {
                action: 'personal-token.created',
                actor_user_id: who,
                subject_type: 'PersonalToken',
                detail: { owner: who, expires: 'never' },
            },
        ])
    })

    test('the label is trimmed, and refused empty, too long or unprintable', async () => {
        expect((await issue({ label: '  ci runner  ' })).row.label).toBe('ci runner')
        for (const label of ['', '   ', 'x'.repeat(101), 'tab\there', 'zero​width']) {
            expect(await refusal(() => issue({ label }))).toBe('invalid-label')
        }
        expect(await refusal(() => issue({ label: 'x'.repeat(100) }))).toBe('issued')
    })

    test('an expiry must be in the future and within a year', async () => {
        expect(await refusal(() => issue({ expiresAt: new Date(Date.now() - 1000) }))).toBe('invalid-expiry')
        expect(await refusal(() => issue({ expiresAt: new Date(Date.now() + 367 * DAY) }))).toBe('invalid-expiry')
        expect(await refusal(() => issue({ expiresAt: new Date(Number.NaN) }))).toBe('invalid-expiry')
        expect(await refusal(() => issue({ expiresAt: new Date(Date.now() + 30 * DAY) }))).toBe('issued')
    })

    test('refuses past the live cap in a team', async () => {
        for (let i = 0; i < tokens.PERSONAL_TOKENS_MAX_LIVE; i++) await issue({ label: `t${i}` })
        expect(await refusal(() => issue())).toBe('too-many')
    })

    test("refuses past the day's mints in a team, revoked ones included", async () => {
        for (let i = 0; i < tokens.PERSONAL_TOKENS_MAX_DAILY; i++) {
            const { row } = await issue({ label: `t${i}` })
            await tokens.revokeOwnPersonalToken({ tenantId: harbor, userId: who, id: row.id })
        }
        expect(await refusal(() => issue())).toBe('too-many')
    })

    test("SSSB's verifier cannot be swapped out under its identity", () => {
        expect(Object.isFrozen(personalTokens)).toBe(true)
        expect(() => {
            ;(personalTokens as { verify: unknown }).verify = () => Promise.resolve(null)
        }).toThrow(TypeError)
    })

    test('refuses while an erasure of the person runs', async () => {
        await fakeDb
            .getDb()
            .insertInto('personal_data_requests')
            .values({
                tenant_id: harbor,
                kind: 'erase',
                state: 'running',
                subject_user_id: who,
                subject_emails: [`${who}@example.test`],
                requested_by: who,
            })
            .execute()
        expect(await refusal(() => issue())).toBe('erasing')
    })

    test('a programming error for ids that are not uuids, or a machine as the person', async () => {
        await expect(issue({ tenantId: 'harbor' })).rejects.toThrow(/uuids/)
        await expect(issue({ userId: 'system:scheduler' })).rejects.toThrow(/person/)
        await expect(issue({ userId: '' })).rejects.toThrow(/person/)
    })
})

describe('a token at a route (requirePersonCaller with personalTokens)', () => {
    test('acts as its person in its team, with the api-token credential, and records its use', async () => {
        const { token, row } = await issue()
        const caller = await requirePersonCaller(call(token), personalTokens)
        expect(caller.actor).toMatchObject({
            kind: 'person',
            userId: who,
            activeOrgId: depot,
            manageAll: false,
            credential: { kind: 'api-token', id: row.id },
        })
        expect(caller.tenantId).toBe(harbor)
        expect(caller.user).toBe(null)
        const [listed] = await tokens.listOwnPersonalTokens(harbor, who)
        expect(listed!.lastUsedAt).not.toBe(null)
    })

    test('records the api-token credential on what its person writes, as the audit list reads it', async () => {
        const { auditActorOf, recordAuditEventIn } = await import('../db/audit')
        const { token, row } = await issue()
        const { actor, tenantId, org } = await requirePersonCaller(call(token), personalTokens)
        await fakeDb.withTenant(tenantId, (trx) =>
            recordAuditEventIn(fakeDb, trx, {
                orgId: org.id,
                ...auditActorOf(actor),
                action: 'docket.created',
                subjectType: 'Docket',
                subjectId: `docket-${who}`,
            }),
        )
        const written = await fakeDb.withTenant(tenantId, (trx) =>
            trx
                .selectFrom('audit_events')
                .select(['actor_user_id', 'credential_kind', 'credential_id'])
                .where('subject_id', '=', `docket-${who}`)
                .executeTakeFirstOrThrow(),
        )
        expect(written).toEqual({ actor_user_id: who, credential_kind: 'api-token', credential_id: row.id })
    })

    test('anything else in the header is a 401: garbage, another secret, another tenant, a revoked token', async () => {
        const { token, row } = await issue()
        const forged = `${token.slice(0, -1)}${token.endsWith('0') ? '1' : '0'}`
        const otherTenant = token.replace(harbor.replaceAll('-', ''), lakeside.replaceAll('-', ''))
        for (const text of ['nope', '', forged, otherTenant, token.toUpperCase(), `${token} `.repeat(2)]) {
            await expect(requirePersonCaller(call(text), personalTokens)).rejects.toBeInstanceOf(AuthRequiredError)
        }
        expect(await tokens.revokeOwnPersonalToken({ tenantId: harbor, userId: who, id: row.id })).toBe(true)
        await expect(requirePersonCaller(call(token), personalTokens)).rejects.toBeInstanceOf(AuthRequiredError)
    })

    test("a refused token is not revoked while the team's member list still names its person, or names nobody", async () => {
        const { token } = await issue()
        standing.member = null
        // A member read that answers null while the person is listed (a ban, say), or an empty list (a team row not
        // yet bound to its provider organization): refused now, and judged again next time.
        standing.listed = [{ id: who, name: null, email: `${who}@example.test`, role: 'member', status: 'active' }]
        await expect(requirePersonCaller(call(token), personalTokens)).rejects.toBeInstanceOf(AuthRequiredError)
        standing.listed = []
        await expect(requirePersonCaller(call(token), personalTokens)).rejects.toBeInstanceOf(AuthRequiredError)
        expect((await tokens.listOwnPersonalTokens(harbor, who)).map((t) => t.revokedAt)).toEqual([null])
        standing.member = { role: 'member', restricted: false } as MemberStanding
        expect((await requirePersonCaller(call(token), personalTokens)).actor.userId).toBe(who)
    })

    test('a person no longer in the team is refused, and their tokens there are revoked for it', async () => {
        const first = await issue({ label: 'one' })
        await issue({ label: 'two' })
        standing.member = null
        await expect(requirePersonCaller(call(first.token), personalTokens)).rejects.toBeInstanceOf(AuthRequiredError)
        const listed = await tokens.listOwnPersonalTokens(harbor, who)
        expect(listed.map((t) => t.revokedReason)).toEqual(['standing', 'standing'])
        const audit = await fakeDb
            .getDb()
            .selectFrom('audit_events')
            .select(['actor_user_id', 'detail'])
            .where('action', '=', 'personal-token.revoked')
            .where('subject_id', '=', first.row.id)
            .execute()
        expect(audit).toEqual([{ actor_user_id: 'system:personal-tokens', detail: { owner: who, reason: 'standing' } }])
        // Back in the team, the token stays revoked.
        standing.member = { role: 'member', restricted: false } as MemberStanding
        await expect(requirePersonCaller(call(first.token), personalTokens)).rejects.toBeInstanceOf(AuthRequiredError)
    })

    test("an app's verifier may not claim SSSB's api-token kind", async () => {
        const impostor = {
            header: 'x-fixture-badge',
            verify: () =>
                Promise.resolve({
                    userId: who,
                    tenantId: harbor,
                    orgId: depot,
                    credential: { kind: 'api-token' as const, id: 'x' },
                }),
        }
        const request = new Request('http://localhost/api/dockets', { headers: { 'x-fixture-badge': 'anything' } })
        await expect(requirePersonCaller(request, impostor)).rejects.toThrow(/may not claim/)
    })
})

describe('revoking', () => {
    test("only the owner's own live token, once, and never another tenant's", async () => {
        const { row } = await issue()
        expect(await tokens.revokeOwnPersonalToken({ tenantId: harbor, userId: 'someone-else', id: row.id })).toBe(
            false,
        )
        expect(await tokens.revokeOwnPersonalToken({ tenantId: lakeside, userId: who, id: row.id })).toBe(false)
        expect(await tokens.revokeOwnPersonalToken({ tenantId: harbor, userId: who, id: 'not-a-uuid' })).toBe(false)
        expect(await tokens.revokeOwnPersonalToken({ tenantId: harbor, userId: who, id: row.id })).toBe(true)
        expect(await tokens.revokeOwnPersonalToken({ tenantId: harbor, userId: who, id: row.id })).toBe(false)
        const [listed] = await tokens.listOwnPersonalTokens(harbor, who)
        expect(listed).toMatchObject({ revokedReason: 'owner', teamName: expect.any(String) })
    })

    test("a member's removal revokes their live tokens in that team, under the manager", async () => {
        await issue({ label: 'a' })
        await issue({ label: 'b' })
        const revoked = await tokens.revokeMemberPersonalTokens({
            tenantId: harbor,
            orgId: depot,
            userId: who,
            actorUserId: 'fixture-lead',
        })
        expect(revoked).toBe(2)
        const listed = await tokens.listOwnPersonalTokens(harbor, who)
        expect(listed.map((t) => t.revokedReason)).toEqual(['member-removed', 'member-removed'])
    })
})
