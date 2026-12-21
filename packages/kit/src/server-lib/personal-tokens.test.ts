import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { makeTestTmpDir } from '../testing/tmp-dir'
import type { MemberStanding, Membership } from '../ports/auth'
import { AuthRequiredError } from '../ports/errors'
import type { RevokedBy, RevokePersonalTokensIn } from './personal-tokens'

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
/** What the port answers when asked whether the deployment requires a second factor of a token's person. */
const coverage = { asked: [] as string[], answer: (): Promise<boolean> => Promise.resolve(false) }
vi.mock('../adapters/index', async () => ({
    db: (await import('../adapters/fake/db')).fakeDb,
    auth: {
        requireUser: () => Promise.reject(new AuthRequiredError()),
        getMember: () => Promise.resolve(standing.member),
        listMembers: () => Promise.resolve(standing.listed),
        secondFactorCoversAccount: (tenantSlug: string, userId: string) => {
            coverage.asked.push(`${tenantSlug} ${userId}`)
            return coverage.answer()
        },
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

const tokens = await import('./personal-tokens')
const { requirePersonCaller } = await import('./person-caller')
const { fakeDb } = await import('../adapters/fake/db')
const { tenantIdForSlug } = await import('../db/tenant-lookup')
const { orgIdForSlug } = await import('../db/org-lookup')
const { issuePersonalToken, personalTokens, PersonalTokenRefusedError } = tokens
const { forgetRefusedTokens } = await import('./failed-sign-ins')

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
    coverage.asked = []
    coverage.answer = () => Promise.resolve(false)
    capSeam.value = undefined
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

    test("applies the deployment's lower cap, refused past it", async () => {
        capSeam.value = { maxLivePerPerson: 2 }
        await issue({ label: 'a' })
        await issue({ label: 'b' })
        expect(await refusal(() => issue({ label: 'c' }))).toBe('too-many')
    })

    test("under revoke-least-recently-used, mints and revokes the least recently used, audited as the cap's", async () => {
        capSeam.value = { maxLivePerPerson: 2, onCap: 'revoke-least-recently-used' }
        const first = await issue({ label: 'a', credential: { kind: 'session', id: null } })
        await issue({ label: 'b' })
        const third = await issue({ label: 'c', credential: { kind: 'session', id: null } })
        const listed = await tokens.listOwnPersonalTokens(harbor, who)
        expect(listed.filter((t) => t.revokedAt === null).map((t) => t.label)).toEqual(['c', 'b'])
        expect(listed.find((t) => t.id === first.row.id)).toMatchObject({ revokedReason: 'cap' })
        const audit = await fakeDb
            .getDb()
            .selectFrom('audit_events')
            .select(['action', 'actor_user_id', 'credential_kind', 'detail'])
            .where('subject_id', '=', first.row.id)
            .where('action', '=', 'personal-token.revoked')
            .execute()
        expect(audit).toEqual([
            {
                action: 'personal-token.revoked',
                actor_user_id: who,
                credential_kind: 'session',
                detail: { owner: who, reason: 'cap' },
            },
        ])
        expect(third.row.revokedAt).toBeNull()
    })

    test('a cap the seam declares that SSSB cannot take is a programming error, and nothing is minted', async () => {
        capSeam.value = { maxLivePerPerson: 26 }
        await expect(issue()).rejects.toThrow(/maxLivePerPerson must be a whole number from 1 to 25/)
        expect(await tokens.listOwnPersonalTokens(harbor, who)).toEqual([])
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

    test('a token minted before its person was removed and added again is refused, and only it is revoked (#1009)', async () => {
        const old = await issue({ label: 'old' })
        const other = await issue({ label: 'other' })
        // Taken out of the team at the identity provider and added back: the membership began after the tokens.
        const listedAgain = {
            id: who,
            name: null,
            email: `${who}@example.test`,
            role: 'member' as const,
            status: 'active' as const,
        }
        standing.listed = [listedAgain]
        standing.member = {
            role: 'member',
            restricted: false,
            memberSince: new Date(Date.now() + 10 * 60_000).toISOString(),
        } as MemberStanding
        await expect(requirePersonCaller(call(old.token), personalTokens)).rejects.toBeInstanceOf(AuthRequiredError)
        const listed = await tokens.listOwnPersonalTokens(harbor, who)
        expect(Object.fromEntries(listed.map((t) => [t.label, t.revokedReason]))).toEqual({
            old: 'standing',
            other: null,
        })
        // The other stops on its own use, as it was minted before the membership too.
        await expect(requirePersonCaller(call(other.token), personalTokens)).rejects.toBeInstanceOf(AuthRequiredError)
        expect((await tokens.listOwnPersonalTokens(harbor, who)).every((t) => t.revokedReason === 'standing')).toBe(
            true,
        )
    })

    test('a membership said to begin within five minutes after a token is taken for the same one (clock skew)', async () => {
        const { token } = await issue()
        standing.member = {
            role: 'member',
            restricted: false,
            memberSince: new Date(Date.now() + 2 * 60_000).toISOString(),
        } as MemberStanding
        expect((await requirePersonCaller(call(token), personalTokens)).actor.userId).toBe(who)
    })

    test('a token minted without a second factor is refused and revoked once one is required of its person (#985)', async () => {
        const { token } = await issue()
        expect((await requirePersonCaller(call(token), personalTokens)).actor.userId).toBe(who)
        expect(coverage.asked).toEqual([`harbor ${who}`])
        // Not required: remembered for a while, so the provider is not asked on every use.
        await requirePersonCaller(call(token), personalTokens)
        expect(coverage.asked).toHaveLength(1)

        coverage.answer = () => Promise.resolve(true)
        who = `${who}-covered`
        const covered = await issue({ label: 'covered' })
        await expect(requirePersonCaller(call(covered.token), personalTokens)).rejects.toBeInstanceOf(AuthRequiredError)
        expect((await tokens.listOwnPersonalTokens(harbor, who)).map((t) => t.revokedReason)).toEqual(['second-factor'])
        const audit = await fakeDb
            .getDb()
            .selectFrom('audit_events')
            .select(['actor_user_id', 'detail'])
            .where('action', '=', 'personal-token.revoked')
            .where('subject_id', '=', covered.row.id)
            .execute()
        expect(audit).toEqual([
            { actor_user_id: 'system:personal-tokens', detail: { owner: who, reason: 'second-factor' } },
        ])
    })

    test('a token minted with a second factor is never asked about', async () => {
        coverage.answer = () => Promise.resolve(true)
        const { token } = await issue({ secondFactor: true })
        expect((await requirePersonCaller(call(token), personalTokens)).actor.userId).toBe(who)
        expect(coverage.asked).toEqual([])
    })

    test('a coverage read that fails refuses the call and revokes nothing', async () => {
        coverage.answer = () => Promise.reject(new Error('provider down'))
        const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
        const { token } = await issue()
        await expect(requirePersonCaller(call(token), personalTokens)).rejects.toBeInstanceOf(AuthRequiredError)
        expect((await tokens.listOwnPersonalTokens(harbor, who)).map((t) => t.revokedAt)).toEqual([null])
        expect(errors).toHaveBeenCalledWith(expect.stringMatching(/second factor was not judged/))
        errors.mockRestore()
    })

    test('a recent "not required" answer stands while the provider cannot answer, for fifteen minutes', async () => {
        const { token } = await issue()
        const start = Date.now()
        const clock = vi.spyOn(Date, 'now')
        const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
        try {
            clock.mockReturnValue(start)
            expect((await requirePersonCaller(call(token), personalTokens)).actor.userId).toBe(who)
            coverage.answer = () => Promise.reject(new Error('throttled'))
            clock.mockReturnValue(start + 14 * 60_000)
            expect((await requirePersonCaller(call(token), personalTokens)).actor.userId).toBe(who)
            // A failed ask waits a minute before the next: the provider is not asked on every use while it fails.
            const asked = coverage.asked.length
            clock.mockReturnValue(start + 14 * 60_000 + 30_000)
            expect((await requirePersonCaller(call(token), personalTokens)).actor.userId).toBe(who)
            expect(coverage.asked).toHaveLength(asked)
            clock.mockReturnValue(start + 16 * 60_000)
            await expect(requirePersonCaller(call(token), personalTokens)).rejects.toBeInstanceOf(AuthRequiredError)
            expect((await tokens.listOwnPersonalTokens(harbor, who)).map((t) => t.revokedAt)).toEqual([null])
        } finally {
            clock.mockRestore()
            errors.mockRestore()
        }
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

describe('a refused token on the audit trail (sign-in.failed, safeinsights/sssb#108)', () => {
    beforeEach(() => forgetRefusedTokens())

    async function failedRows(tokenId: string) {
        return fakeDb
            .getDb()
            .selectFrom('audit_events')
            .select([
                'tenant_id',
                'org_id',
                'actor_user_id',
                'subject_type',
                'subject_id',
                'credential_kind',
                'credential_id',
                'detail',
            ])
            .where('action', '=', 'sign-in.failed')
            .where('credential_id', '=', tokenId)
            .execute()
    }

    /** The answer a route gives the caller: its status and its body. */
    async function answer(token: string): Promise<string> {
        const { withPortErrors } = await import('./route-respond')
        const response = await withPortErrors(call(token), async () => {
            await requirePersonCaller(call(token), personalTokens)
            return new Response('acted')
        })
        return `${response.status} ${await response.text()}`
    }

    test('records a revoked token once, in its own tenant and team, as its owner, by the token, never its text', async () => {
        const { token, row } = await issue()
        expect(await tokens.revokeOwnPersonalToken({ tenantId: harbor, userId: who, id: row.id })).toBe(true)
        for (let i = 0; i < 3; i++)
            await expect(requirePersonCaller(call(token), personalTokens)).rejects.toBeInstanceOf(AuthRequiredError)
        // The process forgets (another server, a restart): the database's own window still holds it to one row.
        forgetRefusedTokens()
        await expect(requirePersonCaller(call(token), personalTokens)).rejects.toBeInstanceOf(AuthRequiredError)
        const rows = await failedRows(row.id)
        expect(rows).toEqual([
            {
                tenant_id: harbor,
                org_id: depot,
                actor_user_id: who,
                subject_type: 'PersonalToken',
                subject_id: row.id,
                credential_kind: 'api-token',
                credential_id: row.id,
                detail: { reason: 'revoked' },
            },
        ])
        expect(JSON.stringify(rows)).not.toContain(token.slice(42))
    })

    test('records an expired token as expired', async () => {
        const { token, row } = await issue({ expiresAt: new Date(Date.now() + DAY) })
        await fakeDb
            .getDb()
            .updateTable('personal_tokens')
            .set({
                expires_at: new Date(Date.now() - 1_000).toISOString() as never,
                created_at: new Date(Date.now() - DAY).toISOString() as never,
            })
            .where('id', '=', row.id)
            .execute()
        await expect(requirePersonCaller(call(token), personalTokens)).rejects.toBeInstanceOf(AuthRequiredError)
        expect((await failedRows(row.id)).map((r) => r.detail)).toEqual([{ reason: 'expired' }])
    })

    test('records a token whose owner left its team as standing, and nothing more for it in the window', async () => {
        const { token, row } = await issue()
        standing.member = null
        await expect(requirePersonCaller(call(token), personalTokens)).rejects.toBeInstanceOf(AuthRequiredError)
        // Now revoked for it (`standing`): refused again in the window, and not written again.
        await expect(requirePersonCaller(call(token), personalTokens)).rejects.toBeInstanceOf(AuthRequiredError)
        const rows = await failedRows(row.id)
        expect(rows.map((r) => [r.actor_user_id, r.org_id, r.detail])).toEqual([[who, depot, { reason: 'standing' }]])
    })

    /** Moves the token's `sign-in.failed` rows out of their window, and makes this process forget them. */
    async function pastTheWindow(tokenId: string) {
        await fakeDb
            .getDb()
            .updateTable('audit_events')
            .set({ at: new Date(Date.now() - 16 * 60 * 1_000).toISOString() as never })
            .where('action', '=', 'sign-in.failed')
            .where('credential_id', '=', tokenId)
            .execute()
        forgetRefusedTokens()
    }

    test('records nothing more for a token revoked when its owner left the team, past the window too', async () => {
        const { token, row } = await issue()
        standing.member = null
        await expect(requirePersonCaller(call(token), personalTokens)).rejects.toBeInstanceOf(AuthRequiredError)
        await pastTheWindow(row.id)
        // Revoked for `standing`: its owner is gone from the team, so the team's trail takes no more of their refusals.
        await expect(requirePersonCaller(call(token), personalTokens)).rejects.toBeInstanceOf(AuthRequiredError)
        expect((await failedRows(row.id)).map((r) => r.detail)).toEqual([{ reason: 'standing' }])
    })

    test("records nothing for a token revoked by a manager's removal of its owner", async () => {
        const { token, row } = await issue()
        expect(
            await tokens.revokeMemberPersonalTokens({
                tenantId: harbor,
                orgId: depot,
                userId: who,
                actorUserId: 'fixture-lead',
            }),
        ).toBe(1)
        standing.member = null
        await expect(requirePersonCaller(call(token), personalTokens)).rejects.toBeInstanceOf(AuthRequiredError)
        expect(await failedRows(row.id)).toEqual([])
    })

    test('records nothing for a token that stopped more than a week ago, revoked or expired', async () => {
        const revoked = await issue({ label: 'revoked' })
        const expired = await issue({ label: 'expired', expiresAt: new Date(Date.now() + DAY) })
        const recent = await issue({ label: 'recent' })
        const raw = fakeDb.getDb()
        await raw
            .updateTable('personal_tokens')
            .set({
                created_at: new Date(Date.now() - 10 * DAY).toISOString() as never,
                revoked_at: new Date(Date.now() - 8 * DAY).toISOString() as never,
                revoked_reason: 'owner',
            })
            .where('id', '=', revoked.row.id)
            .execute()
        await raw
            .updateTable('personal_tokens')
            .set({
                created_at: new Date(Date.now() - 10 * DAY).toISOString() as never,
                expires_at: new Date(Date.now() - 8 * DAY).toISOString() as never,
            })
            .where('id', '=', expired.row.id)
            .execute()
        await raw
            .updateTable('personal_tokens')
            .set({
                created_at: new Date(Date.now() - 10 * DAY).toISOString() as never,
                revoked_at: new Date(Date.now() - 6 * DAY).toISOString() as never,
                revoked_reason: 'owner',
            })
            .where('id', '=', recent.row.id)
            .execute()
        for (const { token } of [revoked, expired, recent])
            await expect(requirePersonCaller(call(token), personalTokens)).rejects.toBeInstanceOf(AuthRequiredError)
        expect(await failedRows(revoked.row.id)).toEqual([])
        expect(await failedRows(expired.row.id)).toEqual([])
        expect((await failedRows(recent.row.id)).map((r) => r.detail)).toEqual([{ reason: 'revoked' }])
    })

    /** Writes `count` `sign-in.failed` rows in the team `orgId` now, as `actor`'s; returns a function that removes them. */
    async function fillWindow(orgId: string, actor: string, count: number) {
        const raw = fakeDb.getDb()
        await raw
            .insertInto('audit_events')
            .values(
                Array.from({ length: count }, () => ({
                    tenant_id: harbor,
                    org_id: orgId,
                    actor_user_id: actor,
                    action: 'sign-in.failed',
                    subject_type: 'PersonalToken',
                    subject_id: crypto.randomUUID(),
                    credential_kind: 'api-token',
                    credential_id: crypto.randomUUID(),
                    detail: JSON.stringify({ reason: 'revoked' }) as never,
                })),
            )
            .execute()
        return {
            age: () =>
                raw
                    .updateTable('audit_events')
                    .set({ at: new Date(Date.now() - 16 * 60 * 1_000).toISOString() as never })
                    .where('actor_user_id', '=', actor)
                    .where('org_id', '=', orgId)
                    .execute(),
            remove: () => raw.deleteFrom('audit_events').where('actor_user_id', '=', actor).execute(),
        }
    }

    /** A token of `userId` in `orgId`, revoked by its owner, and refused once at a route. */
    async function refuseRevoked(userId: string, orgId: string) {
        const { token, row } = await issue({ userId, orgId })
        expect(await tokens.revokeOwnPersonalToken({ tenantId: harbor, userId, id: row.id })).toBe(true)
        await expect(requirePersonCaller(call(token), personalTokens)).rejects.toBeInstanceOf(AuthRequiredError)
        return { token, row }
    }

    test("one person at their cap in a team writes nothing more there, and stops nobody else's row", async () => {
        const { FAILED_SIGN_IN_OWNER_CAP } = await import('../db/sign-ins')
        const annex = (await orgIdForSlug(fakeDb, harbor, 'annex'))!
        // This case's person has already written their cap's rows in the team's window, from other tokens.
        const filled = await fillWindow(annex, who, FAILED_SIGN_IN_OWNER_CAP)
        try {
            const own = await refuseRevoked(who, annex)
            expect(await failedRows(own.row.id)).toEqual([])
            // Another member of the same team is not held by it.
            const other = await refuseRevoked(`${who}-colleague`, annex)
            expect(await failedRows(other.row.id)).toHaveLength(1)
            // Once the person's rows are older than the window, their token's refusal is written.
            await filled.age()
            forgetRefusedTokens()
            await expect(requirePersonCaller(call(own.token), personalTokens)).rejects.toBeInstanceOf(AuthRequiredError)
            expect((await failedRows(own.row.id)).map((r) => r.org_id)).toEqual([annex])
        } finally {
            await filled.remove()
        }
    })

    test("a team at its cap writes nothing more but a standing row, and another team's are written", async () => {
        const { FAILED_SIGN_IN_TEAM_CAP } = await import('../db/sign-ins')
        const steward = (await orgIdForSlug(fakeDb, harbor, 'steward'))!
        const filled = await fillWindow(steward, `cap-filler-${who}`, FAILED_SIGN_IN_TEAM_CAP)
        try {
            const capped = await refuseRevoked(who, steward)
            expect(await failedRows(capped.row.id)).toEqual([])
            const elsewhere = await refuseRevoked(who, depot)
            expect(await failedRows(elsewhere.row.id)).toHaveLength(1)
            // The one row that says an owner is gone from the team is never capped.
            const { token, row } = await issue({ userId: `${who}-leaver`, orgId: steward })
            standing.member = null
            await expect(requirePersonCaller(call(token), personalTokens)).rejects.toBeInstanceOf(AuthRequiredError)
            expect((await failedRows(row.id)).map((r) => r.detail)).toEqual([{ reason: 'standing' }])
        } finally {
            await filled.remove()
        }
    })

    test('writes nothing for a token that matches no row, and answers every refusal alike', async () => {
        const { token, row } = await issue()
        const forged = `${token.slice(0, -1)}${token.endsWith('0') ? '1' : '0'}`
        const before = await fakeDb
            .getDb()
            .selectFrom('audit_events')
            .select('id')
            .where('action', '=', 'sign-in.failed')
            .execute()
        const unmatched = await answer(forged)
        const garbage = await answer('nope')
        const after = await fakeDb
            .getDb()
            .selectFrom('audit_events')
            .select('id')
            .where('action', '=', 'sign-in.failed')
            .execute()
        expect(after).toHaveLength(before.length)
        expect(await tokens.revokeOwnPersonalToken({ tenantId: harbor, userId: who, id: row.id })).toBe(true)
        const recorded = await answer(token)
        expect(await failedRows(row.id)).toHaveLength(1)
        // The same 401, status and body, whether a row was written or not.
        expect(recorded).toMatch(/^401 /)
        expect(recorded).toBe(unmatched)
        expect(recorded).toBe(garbage)
    })
})

describe('revoking', () => {
    test("revokePersonalTokensIn revokes on the app's own transaction, in its tenant, with the app's code", async () => {
        await issue({ label: 'a' })
        const other = await issuePersonalToken({
            tenantId: lakeside,
            orgId: (await orgIdForSlug(fakeDb, lakeside, 'wharf'))!,
            userId: who,
            label: 'elsewhere',
            expiresAt: null,
        })
        // typed by the public subpath's own exports, as an app's change would be
        const by: RevokedBy = { actorUserId: 'fixture-lead' }
        const input: RevokePersonalTokensIn = { personId: who, code: 'role-removed', by }
        // Rolled back with the app's change: nothing revoked, nothing audited.
        await expect(
            fakeDb.withTenant(harbor, async (trx) => {
                expect(await tokens.revokePersonalTokensIn(fakeDb, trx, input)).toBe(1)
                throw new Error('the app change failed')
            }),
        ).rejects.toThrow('the app change failed')
        expect((await tokens.listOwnPersonalTokens(harbor, who))[0]).toMatchObject({ revokedAt: null })
        // Committed with it: the tenant's token alone, under the app's actor, reason `app` with its code.
        const revoked = await fakeDb.withTenant(harbor, (trx) => tokens.revokePersonalTokensIn(fakeDb, trx, input))
        expect(revoked).toBe(1)
        expect((await tokens.listOwnPersonalTokens(harbor, who))[0]).toMatchObject({ revokedReason: 'app' })
        expect((await tokens.listOwnPersonalTokens(lakeside, who))[0]).toMatchObject({
            id: other.row.id,
            revokedAt: null,
        })
        const audit = await fakeDb
            .getDb()
            .selectFrom('audit_events')
            .select(['actor_user_id', 'detail'])
            .where('action', '=', 'personal-token.revoked')
            .where('detail', '@>', JSON.stringify({ owner: who }) as never)
            .execute()
        expect(audit).toEqual([
            { actor_user_id: 'fixture-lead', detail: { owner: who, reason: 'app', code: 'role-removed' } },
        ])
    })

    test('revokePersonalTokensIn takes the lock a mint takes, however the scope spells the tenant', async () => {
        const { family } = await import('../db/family')
        const lockKey = vi.spyOn(family, 'lockKey')
        try {
            await issue()
            const minted = lockKey.mock.calls.map(([, key]) => key)
            expect(minted).toHaveLength(1)
            lockKey.mockClear()
            // Braces, upper case and no hyphens: a spelling the isolation policies' `::uuid` cast reads as the same tenant.
            const spelled = `{${harbor.replaceAll('-', '').toUpperCase()}}`
            const input: RevokePersonalTokensIn = {
                personId: who,
                code: 'role-removed',
                by: { actorUserId: 'fixture-lead' },
            }
            expect(await fakeDb.withTenant(spelled, (trx) => tokens.revokePersonalTokensIn(fakeDb, trx, input))).toBe(1)
            expect(lockKey.mock.calls.map(([, key]) => key)).toEqual(minted)
        } finally {
            lockKey.mockRestore()
        }
    })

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
