import { auth } from '../adapters/index'
import { AuthRequiredError } from '../ports/errors'
import {
    markSessionPasswordPassed,
    markSessionSecondFactorPassed,
    sessionFirstFactorCheckMs,
} from '../adapters/fake/auth'
import {
    checkProof,
    confirmAuthenticator,
    proofCanStart,
    type ProofRefusal,
    regenerateBackupCodes,
    removeAuthenticator,
    reverificationWindowMinutes,
    secondFactorStateFor,
    startAuthenticator,
    type StoreOutcome,
} from '../adapters/fake/second-factor-store'
import { reverificationDue, simulatedPassword } from '../core/simulated-identity'
import type { SecondFactorProof } from '../ports/second-factor'

/**
 * The simulated identity provider's second-factor routes, served by the Simulator's catch-all
 * (`./simulator-api.ts`'s `ROUTES`, under `second-factor/*`): what `@sssb/kit/adapters/fake/second-factor-client`
 * calls in simulated mode, as the real client calls the identity provider's own API. INTERNAL: no `exports` entry.
 *
 * - GET `second-factor/state`: `{ factors, backupCodes }`.
 * - POST `second-factor/start` `{ proof? }`: a new pending authenticator secret, `{ status: 'done', value: { secret, uri } }`.
 *   Clerk's reverification, as SSSB models it: a person with no second factor whose session's last check of their first
 *   factor (its sign-in, or a password it proved since; a code does not count) is older than the window
 *   (`reverificationWindowMinutes`, 10 minutes by default) is first asked for their password,
 *   `{ status: 'confirm', needs: ['password'] }`, and sets up once `{ proof: { password } }` is their simulated password
 *   (`simulatedPassword`), which the session's `ff` claim then records. A wrong one is `invalid-code`, as the real client
 *   reports Clerk's (`form_password_incorrect`), and is not counted towards a lockout (Clerk's policy for passwords is
 *   unverified, so the fake keeps its own, for codes only).
 * - POST `second-factor/confirm` `{ code }`: sets it up, answering the backup codes once.
 * - POST `second-factor/remove` and `second-factor/backup-codes`: without a proof, `{ status: 'confirm', needs: ['code'] }`
 *   (or a refusal when the change cannot start), whatever the session's age, as the real screen asks for a fresh check
 *   before either; with `{ proof: { code, kind? } }`, the change, once the code is taken, which counts as the session's
 *   check (`sf`), as Clerk's verification refreshes `fva`.
 * - POST `second-factor/verify` `{ proof? }`: a step-up, as removal asks: once the code is taken, the session's `sf`
 *   claim says it passed a second factor now, and the answer is `{ status: 'done', value: null }`.
 *
 * EACH ROUTE ACTS ON THE SIGNED-IN PERSON AND NOBODY ELSE: the person is the session's (`requireSelf`: a user, or a
 * person whose session lacks only a required second factor, who sets one up here; 401 signed out), and
 * nothing in the body or the query names an account; only `code`, `proof.code`, `proof.kind` and `proof.password` are
 * read. That is a
 * structural self-only guarantee, as the profile route's is, rather than `authorize(...)`: the `User` subject is
 * self-only (`../core/abilities.ts`), so asking whether the caller may update their own could only answer yes. The
 * catch-all puts every route here behind the simulated-mode 404 and the cross-site guard. An outcome is the port's (`SecondFactorOutcome`) without its functions: the client
 * puts them back. A refusal answers with a 4xx status as well, so a log shows it.
 */

type Outcome =
    | { status: 'done'; value: unknown }
    | { status: 'confirm'; needs: readonly ('code' | 'password')[] }
    | { status: 'refused'; reason: ProofRefusal }

/** The longest code read: far past a backup code's ten characters and their separators, short of any abuse. */
const MAX_CODE_LENGTH = 64

const REFUSAL_STATUS: Readonly<Record<ProofRefusal, number>> = {
    'invalid-code': 422,
    'too-many-attempts': 429,
    failed: 409,
}

function answer(outcome: Outcome): Response {
    return Response.json(outcome, { status: outcome.status === 'refused' ? REFUSAL_STATUS[outcome.reason] : 200 })
}

function fromStore<T>(outcome: StoreOutcome<T>): Response {
    return answer(outcome.status === 'done' ? { status: 'done', value: outcome.value } : outcome)
}

/** The body as a plain object, or null when it is not one (absent, not JSON, an array, a scalar). */
async function jsonObject(request: Request): Promise<Record<string, unknown> | null> {
    const body: unknown = await request.json().catch(() => null)
    return typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : null
}

function invalidPayload(): Response {
    return Response.json({ error: 'invalid-payload' }, { status: 400 })
}

function isCode(value: unknown): value is string {
    return typeof value === 'string' && value.length > 0 && value.length <= MAX_CODE_LENGTH
}

/**
 * The code the store is given for a string `value`: itself, or `''` when it cannot be a code (empty, or past
 * `MAX_CODE_LENGTH`), which the store refuses as a wrong code after its own checks (no factor, locked out) and counts.
 * `null` for a value that is not a string: a malformed body.
 */
function codeFor(value: unknown): string | null {
    if (typeof value !== 'string') return null
    return isCode(value) ? value : ''
}

/** The body's `proof`: absent (`undefined`), a proof, or `null` when it is there but is not one. */
function readProof(body: Record<string, unknown> | null): SecondFactorProof | undefined | null {
    if (!body || !Object.hasOwn(body, 'proof') || body['proof'] === undefined) return undefined
    const proof = body['proof']
    if (typeof proof !== 'object' || proof === null || Array.isArray(proof)) return null
    const code: unknown = (proof as Record<string, unknown>)['code']
    const kind: unknown = (proof as Record<string, unknown>)['kind']
    if (kind !== undefined && kind !== 'authenticator' && kind !== 'backup') return null
    const given = codeFor(code)
    if (given === null) return null
    return kind === undefined ? { code: given } : { code: given, kind }
}

/**
 * The signed-in person these routes act on: a user, or one whose session lacks only the second factor the deployment
 * requires (`pendingSecondFactor`, safeinsights/sssb#421), who must be able to set one up here. Nobody else: 401.
 * Either way it is the session's own person, and only their id and address are read.
 */
async function requireSelf(): Promise<{ id: string; email: string }> {
    const user = await auth.getCurrentUser()
    if (user) return user
    const pending = await auth.pendingSecondFactor?.()
    if (pending) return pending
    throw new AuthRequiredError()
}

/** GET `second-factor/state`. */
async function state(): Promise<Response> {
    const user = await requireSelf()
    return Response.json(secondFactorStateFor(user.id))
}

/** The longest password read: far past any simulated password. */
const MAX_PASSWORD_LENGTH = 256

/** The body's `proof.password`: absent (`undefined`), the password, or `null` when the proof is there but is not one. */
function readPassword(body: Record<string, unknown> | null): string | undefined | null {
    if (!body || !Object.hasOwn(body, 'proof') || body['proof'] === undefined) return undefined
    const proof = body['proof']
    if (typeof proof !== 'object' || proof === null || Array.isArray(proof)) return null
    const password: unknown = (proof as Record<string, unknown>)['password']
    return typeof password === 'string' && password.length <= MAX_PASSWORD_LENGTH ? password : null
}

/**
 * POST `second-factor/start` `{ proof? }`: the account in the URI is the person's own address. Past the window, a
 * person with no second factor proves their password first (the module's header); a person who has one is refused by
 * the store, as the screen offers them no second app.
 */
async function start(request: Request): Promise<Response> {
    const user = await requireSelf()
    const password = readPassword(await jsonObject(request))
    if (password === null) return invalidPayload()
    const due =
        secondFactorStateFor(user.id).factors.length === 0 &&
        reverificationDue(await sessionFirstFactorCheckMs(user.id), Date.now(), reverificationWindowMinutes())
    if (due) {
        if (password === undefined) return answer({ status: 'confirm', needs: ['password'] })
        if (password !== simulatedPassword(user.id)) return answer({ status: 'refused', reason: 'invalid-code' })
        if (!(await markSessionPasswordPassed(user.id))) return answer({ status: 'refused', reason: 'failed' })
    }
    return fromStore(await startAuthenticator(user.id, user.email))
}

/** POST `second-factor/confirm` `{ code }`. */
async function confirm(request: Request): Promise<Response> {
    const user = await requireSelf()
    const code = codeFor((await jsonObject(request))?.['code'])
    if (code === null) return invalidPayload()
    return fromStore(await confirmAuthenticator(user.id, code))
}

/**
 * A sensitive change, `act`, behind a proof: with none, the first answer (confirm, or why it cannot start); with one,
 * the change once the code is taken.
 */
async function sensitive<T>(
    request: Request,
    act: (personId: string, proof: SecondFactorProof) => Promise<StoreOutcome<T>>,
): Promise<Response> {
    const user = await requireSelf()
    const proof = readProof(await jsonObject(request))
    if (proof === null) return invalidPayload()
    if (proof === undefined) {
        const cannot = proofCanStart(user.id)
        return answer(cannot ? { status: 'refused', reason: cannot } : { status: 'confirm', needs: ['code'] })
    }
    return fromStore(await act(user.id, proof))
}

/**
 * POST `second-factor/verify` `{ proof? }`: a step-up (`requireRecentSecondFactor`). With no proof, `confirm` (a code),
 * or why it cannot start (nothing set up, a lockout); with one, the code checked as any other, and once it is taken the
 * session's `sf` claim says it passed a second factor now. The session's own person, and only theirs.
 */
function verify(request: Request): Promise<Response> {
    return sensitive(request, async (personId, proof): Promise<StoreOutcome<null>> => {
        const checked = await checkProof(personId, proof)
        if (!checked.ok) return { status: 'refused', reason: checked.reason }
        return (await markSessionSecondFactorPassed(personId))
            ? { status: 'done', value: null }
            : { status: 'refused', reason: 'failed' }
    })
}

/**
 * `act` after which the session's `sf` claim says it passed a second factor now, when the change happened: the code it
 * took is the session's fresh check, as Clerk's verification before the change refreshes `fva`.
 */
function refreshingSession<T>(
    act: (personId: string, proof: SecondFactorProof) => Promise<StoreOutcome<T>>,
): (personId: string, proof: SecondFactorProof) => Promise<StoreOutcome<T>> {
    return async (personId, proof) => {
        const outcome = await act(personId, proof)
        if (outcome.status === 'done') await markSessionSecondFactorPassed(personId)
        return outcome
    }
}

/** POST `second-factor/remove` `{ proof? }`. */
function remove(request: Request): Promise<Response> {
    return sensitive(request, refreshingSession(removeAuthenticator))
}

/** POST `second-factor/backup-codes` `{ proof? }`. */
function backupCodes(request: Request): Promise<Response> {
    return sensitive(request, refreshingSession(regenerateBackupCodes))
}

type Handler = (request: Request) => Promise<Response>

/** The routes, keyed as the catch-all keys its own (the path after `/api/simulator/`). */
export const SECOND_FACTOR_ROUTES: Readonly<Record<string, Readonly<{ GET?: Handler; POST?: Handler }>>> = {
    'second-factor/state': { GET: state },
    'second-factor/start': { POST: start },
    'second-factor/confirm': { POST: confirm },
    'second-factor/remove': { POST: remove },
    'second-factor/backup-codes': { POST: backupCodes },
    'second-factor/verify': { POST: verify },
}
