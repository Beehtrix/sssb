import { type EnrolledFactor, secondFactorState } from '../../core/second-factor'
import type {
    AuthenticatorKey,
    ProofNeeded,
    SecondFactorChallenge,
    SecondFactorClient,
    SecondFactorOutcome,
    SecondFactorProof,
    SecondFactorState,
} from '../../ports/second-factor'

/**
 * The simulated identity provider's `SecondFactorClient` (`@sssb/kit/ports/second-factor`): the browser side of
 * setting up, removing and renewing the signed-in person's second factor in simulated mode, over the Simulator's
 * `second-factor/*` routes (`@sssb/kit/server-lib/simulator-api`), as the real client calls the identity provider's.
 * BROWSER-SAFE: `fetch` alone, no node import. It names no account, and the routes read none: every call acts on the
 * session's person.
 *
 * Every POST sends `content-type: application/json`, which the routes' cross-site guard asks for. A removal or a
 * renewal first answers `confirm` (a code is asked for), and that outcome's `confirm(proof)` posts again with the proof;
 * a set-up past the reverification window answers `confirm` asking for the password, posted to `start` again.
 * A network failure, a 5xx, an answer that is not an outcome of the expected shape, and a `done` with a status that is
 * not a success are `refused` with `failed`.
 */
export function simulatedSecondFactorClient(basePath: string = '/api/simulator/second-factor'): SecondFactorClient {
    const post = (path: string, body: unknown) =>
        fetch(`${basePath}/${path}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
        })

    return {
        async read() {
            const response = await fetch(`${basePath}/state`)
            if (!response.ok) throw new Error(`second-factor state: ${response.status}`)
            return toState(await response.json())
        },
        startAuthenticator: () => {
            // Past the reverification window, a person with no second factor proves their password, posted to `start` again.
            const withPassword = (proof: SecondFactorProof): Promise<SecondFactorOutcome<AuthenticatorKey>> =>
                outcome(
                    () => post('start', { proof: { password: proof.password ?? '' } }),
                    isAuthenticatorKey,
                    withPassword,
                )
            return outcome(() => post('start', {}), isAuthenticatorKey, withPassword)
        },
        confirmAuthenticator: (code) => outcome(() => post('confirm', { code }), isBackupCodes),
        removeAuthenticator: () => challenge('remove', post, (value): value is void => value === undefined),
        regenerateBackupCodes: () => challenge('backup-codes', post, isBackupCodes),
        // `null` is the route's `done` for a verification: the session, not the body, carries what changed.
        verify: () => challenge('verify', post, (value): value is void => value === null),
    }
}

type Post = (path: string, body: unknown) => Promise<Response>

/**
 * The answer of a call: its body, and whether its status was a success. `null` when it could not be made or the server
 * failed (a network error, a 5xx, no JSON).
 */
async function answerOf(call: () => Promise<Response>): Promise<{ ok: boolean; body: unknown } | null> {
    try {
        const response = await call()
        if (response.status >= 500) return null
        return { ok: response.ok, body: await response.json() }
    } catch {
        return null
    }
}

const FAILED = { status: 'refused', reason: 'failed' } as const

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isRefusal(
    body: Record<string, unknown>,
): body is { status: 'refused'; reason: 'invalid-code' | 'too-many-attempts' | 'failed' } {
    return (
        body['status'] === 'refused' &&
        (body['reason'] === 'invalid-code' || body['reason'] === 'too-many-attempts' || body['reason'] === 'failed')
    )
}

function isAuthenticatorKey(value: unknown): value is AuthenticatorKey {
    return isRecord(value) && typeof value['secret'] === 'string' && typeof value['uri'] === 'string'
}

function isBackupCodes(value: unknown): value is { backupCodes: readonly string[] } {
    const codes = isRecord(value) ? value['backupCodes'] : undefined
    return Array.isArray(codes) && codes.every((code) => typeof code === 'string')
}

/** The proofs asked for, when `needs` is a non-empty list of them; `null` otherwise. */
function needsOf(value: unknown): ProofNeeded[] | null {
    if (!Array.isArray(value) || value.length === 0) return null
    return value.every((need) => need === 'code' || need === 'password') ? (value as ProofNeeded[]) : null
}

/** One call's outcome, with a `confirm` answered by `again`, the same call carrying the proof. */
async function outcome<T>(
    call: () => Promise<Response>,
    isValue: (value: unknown) => value is T,
    again?: (proof: SecondFactorProof) => Promise<SecondFactorOutcome<T>>,
): Promise<SecondFactorOutcome<T>> {
    const answer = await answerOf(call)
    const body = answer?.body
    if (!answer || !isRecord(body)) return FAILED
    if (body['status'] === 'done') {
        // A `void` result arrives as no `value` at all. Done is believed only from a success status.
        const value = body['value']
        return answer.ok && isValue(value) ? { status: 'done', value } : FAILED
    }
    if (isRefusal(body)) return { status: 'refused', reason: body['reason'] }
    const needs = needsOf(body['needs'])
    if (body['status'] === 'confirm' && needs && again) {
        return { status: 'confirm', needs, confirm: again, cancel: () => undefined }
    }
    return FAILED
}

/**
 * A sensitive change: its first answer is `confirm` or a refusal, never `done` (`SecondFactorChallenge`), and its
 * `confirm(proof)` posts the proof to the same route.
 */
async function challenge<T>(
    path: string,
    post: Post,
    isValue: (value: unknown) => value is T,
): Promise<SecondFactorChallenge<T>> {
    const withProof = (proof: SecondFactorProof): Promise<SecondFactorOutcome<T>> =>
        outcome(() => post(path, { proof: proofBody(proof) }), isValue, withProof)
    const first = await outcome(() => post(path, {}), isValue, withProof)
    // A change done before any proof was asked is not one this client reports as done.
    return first.status === 'done' ? FAILED : first
}

/**
 * What of a proof a removal, a renewal and a step-up read: the code and its kind (a set-up's password is posted by
 * `startAuthenticator` itself). The fake offers no phone factor, so a `phone` kind is sent as it is and refused there.
 */
function proofBody(proof: SecondFactorProof): { code: string; kind?: 'authenticator' | 'backup' | 'phone' } {
    const code = proof.code ?? ''
    return proof.kind === undefined ? { code } : { code, kind: proof.kind }
}

/** The state a `state` answer says, read fail-closed: anything but a known factor is left out. */
function toState(body: unknown): SecondFactorState {
    const factors: unknown = isRecord(body) ? body['factors'] : undefined
    const has = (factor: EnrolledFactor) => Array.isArray(factors) && factors.includes(factor)
    return secondFactorState({
        authenticator: has('authenticator'),
        phone: has('phone'),
        backupCodes: isRecord(body) && body['backupCodes'] === true,
    })
}
