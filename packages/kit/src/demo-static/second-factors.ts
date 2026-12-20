import { APP_SLUG } from '@sssb/app-config/identity'
import {
    formatBackupCode,
    generateBackupCodes,
    NO_SECOND_FACTOR,
    normalizeBackupCode,
    type SecondFactorState,
    secondFactorState,
} from '../core/second-factor'
import {
    DEFAULT_REVERIFICATION_MINUTES,
    LOCKOUT_MS,
    MAX_FAILED_ATTEMPTS,
    reverificationDue,
    simulatedPassword,
} from '../core/simulated-identity'
import { base32Decode, generateTotpSecret, hotp, otpauthUri, totpCode, totpStep, verifyTotp } from '../core/totp'
import type {
    AuthenticatorKey,
    SecondFactorChallenge,
    SecondFactorClient,
    SecondFactorOutcome,
    SecondFactorProof,
} from '../ports/second-factor'

/**
 * The static demo's in-memory second factors: the `file://` twin of the simulated provider's store
 * (`../adapters/fake/second-factor-store.ts`), with the same rules (the fake's checks of a broken data file have no twin: nothing here is read from a file). PURE, BROWSER-SAFE TypeScript
 * (ADR-0006): no node import, no `process.env`, no React, no files, no hashing (the unused backup codes are kept
 * normalised in a `Set`, since nothing here is ever written anywhere), and it logs nothing, so no secret or code can
 * reach a console.
 *
 * Per person: the confirmed `secret` (its presence IS the authenticator), a `pendingSecret` (set up, not yet confirmed,
 * which counts for nothing), `lastStep` (the replay floor: the latest time step a code was accepted at, so a code is
 * good once), the unused backup codes, and `failedAttempts` / `lockedUntil` (five wrong codes lock a person out for five
 * minutes). A proof is an authenticator code or an unused backup code, which is spent on use. Removing the last factor
 * ends the backup codes, and codes issued before never work again after a new enrolment.
 *
 * EVERY PERSON'S STATE IS KEPT UNDER THEIR OWN ID and no function here reads another's. `client(who)` is the port
 * (`../ports/second-factor.ts`) acting ONLY on the person `who()` names at the moment of each call, and takes no id.
 * `signInChallenge`, `verifySignIn`, `currentCode`, `backupCode`, `setupCode` and `state` are the host's own: the demo's
 * sign-in step, the Simulator's People-tab readout and the demo fill, as `devSignIn`, `currentAuthenticatorCode`,
 * `writtenBackupCode` and `pendingAuthenticatorCode` are the fake's.
 *
 * Time is `options.now` (the wall clock by default), never a world clock: an authenticator app does not follow one.
 */

// The lockout, the reverification window and the simulated password are the fake store's, from one module.

/** The longest code read: the simulated routes' bound (`server-lib/simulated-second-factor.ts`). */
const MAX_CODE_LENGTH = 64

type Refusal = 'invalid-code' | 'too-many-attempts' | 'failed'

type Outcome<T> = { status: 'done'; value: T } | { status: 'refused'; reason: Refusal }

interface Entry {
    secret?: string
    pendingSecret?: string
    lastStep: number
    /** The unused backup codes, each as `normalizeBackupCode` leaves it. */
    codes: Set<string>
    failedAttempts: number
    lockedUntil: number
}

export interface DemoSecondFactors {
    state(personId: string): SecondFactorState
    signInChallenge(personId: string): { factors: ('authenticator' | 'backup')[] } | null
    verifySignIn(
        personId: string,
        kind: 'authenticator' | 'backup',
        code: string,
    ): 'ok' | 'invalid-code' | 'too-many-attempts'
    currentCode(personId: string): string | null
    /**
     * What `personId` would type into a backup-code field: one of their unused backup codes, as the backup-codes panel
     * showed it (`xxxxx-xxxxx`), or null when none is left (or they have no factor). The demo fill's, as the server's backup-code notebook is
     * (`../adapters/fake/second-factor-store.ts`, `writtenBackupCode`).
     */
    backupCode(personId: string): string | null
    /** The code `personId`'s app shows now for the secret they are setting up, or null with none pending: the demo fill's. */
    setupCode(personId: string): string | null
    /**
     * When the demo's session of `personId` last passed a second factor (epoch milliseconds), or null: its sign-in's
     * second step (`verifySignIn`), a step-up (`client(...).verify`), the code a removal or a renewal takes, and the
     * Simulator's `standIn` set it (for a person who has a factor); `endSession` (which its host calls at sign-in and
     * sign-out), `standIn` for a person with none, and `forget` clear it. The twin of the fake session's `sf` claim and of
     * Clerk's `fva`.
     */
    passedAt(personId: string): number | null
    /**
     * The Simulator becoming `personId`: its control stands in for their sign-in with the code, so their session passed
     * one now, but only where they have a factor set up to give.
     */
    standIn(personId: string): void
    /**
     * Forgets that `personId`'s session passed a second factor, and starts its reverification window again: for the host
     * to call at every sign-in and sign-out, as the fake's sign-in writes a new session's `sst`.
     */
    endSession(personId: string): void
    /** The port client acting ONLY on the person `who()` names at call time (null = signed out: every call refuses `failed`). It takes no person id. */
    client(who: () => { id: string; email: string } | null): SecondFactorClient
    /** Called after every change to any person's state, so a host can re-render. Returns the unsubscribe. */
    subscribe(listener: () => void): () => void
    /** Forgets everything (a world reset to its seed). */
    reset(): void
    /** Forgets one person's factor, backup codes and lockout (their erasure, which leaves nothing of them). */
    forget(personId: string): void
}

function defaultRandom(length: number): Uint8Array {
    return globalThis.crypto.getRandomValues(new Uint8Array(length))
}

/** The code a route reads for a string: itself, or `''` when it cannot be one (empty, or past the bound). */
function boundedCode(value: string): string {
    return value.length > 0 && value.length <= MAX_CODE_LENGTH ? value : ''
}

/** Whether a proof's code is a backup code: said so, or not the six digits an authenticator shows. */
function isBackupProof(proof: SecondFactorProof, code: string): boolean {
    return proof.kind === 'backup' || !/^\d{6}$/.test(code.trim())
}

export function createDemoSecondFactors(
    options: {
        now?: () => number
        random?: (length: number) => Uint8Array
        issuer?: string
        reverificationMinutes?: number
    } = {},
): DemoSecondFactors {
    const now = options.now ?? Date.now
    const random = options.random ?? defaultRandom
    const issuer = options.issuer ?? APP_SLUG
    // A Map keyed by person id: an id like `__proto__` is a key, never the prototype.
    const entries = new Map<string, Entry>()
    const listeners = new Set<() => void>()
    const passed = new Map<string, number>()
    /** When each person's session last proved their first factor: its sign-in, or a password (the `sst`, `ff` twins). */
    const firstFactorAt = new Map<string, number>()
    const windowMinutes = options.reverificationMinutes ?? DEFAULT_REVERIFICATION_MINUTES

    /**
     * Whether `personId` must prove their password before a set-up: no factor, and their last first-factor check (sign-in
     * or password) past the window. A code does not count, as in the fake's `sessionFirstFactorCheckMs`.
     */
    function reverify(personId: string): boolean {
        return !entries.get(personId)?.secret && reverificationDue(firstFactorAt.get(personId), now(), windowMinutes)
    }

    function changed(): void {
        for (const listener of [...listeners]) listener()
    }

    function blank(): Entry {
        return { lastStep: -1, codes: new Set(), failedAttempts: 0, lockedUntil: 0 }
    }

    function isLockedOut(entry: Entry): boolean {
        return now() < entry.lockedUntil || entry.failedAttempts >= MAX_FAILED_ATTEMPTS
    }

    /** One more wrong code: counted, and at the limit a lockout (the count starting again). */
    function fail(entry: Entry): void {
        entry.failedAttempts += 1
        if (entry.failedAttempts >= MAX_FAILED_ATTEMPTS) {
            entry.failedAttempts = 0
            entry.lockedUntil = now() + LOCKOUT_MS
        }
    }

    /** A right code: no count, no lockout. */
    function succeed(entry: Entry): void {
        entry.failedAttempts = 0
        entry.lockedUntil = 0
    }

    function issueBackupCodes(entry: Entry): string[] {
        const issued = generateBackupCodes(random)
        entry.codes = new Set(issued.map(normalizeBackupCode))
        return issued
    }

    /**
     * Checks `proof` for an enrolled person, the ONE place a code from one is accepted (sign-in, removal and
     * regeneration all come through here, so the replay floor, single use and the attempt limit hold for each).
     */
    function checkProof(
        personId: string,
        proof: SecondFactorProof,
        /** False when the caller changes the entry further and announces the change itself. */
        announceSuccess: boolean,
    ): { ok: true } | { ok: false; reason: Refusal } {
        const entry = entries.get(personId)
        // Not enrolled: nothing to check against.
        if (!entry?.secret) return { ok: false, reason: 'failed' }
        if (isLockedOut(entry)) return { ok: false, reason: 'too-many-attempts' }
        const code: unknown = proof.code
        if (typeof code !== 'string' || code.trim() === '') {
            fail(entry)
            changed()
            return { ok: false, reason: 'invalid-code' }
        }
        if (isBackupProof(proof, code)) {
            const normalised = normalizeBackupCode(code)
            if (normalised === '' || !entry.codes.has(normalised)) {
                fail(entry)
                changed()
                return { ok: false, reason: 'invalid-code' }
            }
            entry.codes.delete(normalised)
            succeed(entry)
            if (announceSuccess) changed()
            return { ok: true }
        }
        // The replay floor is ALWAYS passed: a code at or before the last accepted step is refused.
        const verified = verifyTotp(entry.secret, code, now(), { afterStep: entry.lastStep })
        if (!verified.ok) {
            fail(entry)
            changed()
            return { ok: false, reason: 'invalid-code' }
        }
        entry.lastStep = verified.step
        succeed(entry)
        if (announceSuccess) changed()
        return { ok: true }
    }

    function state(personId: string): SecondFactorState {
        const entry = entries.get(personId)
        return secondFactorState({
            authenticator: Boolean(entry?.secret),
            // The demo offers no phone factor (phone stays in safeinsights/sssb#102).
            phone: false,
            backupCodes: (entry?.codes.size ?? 0) > 0,
        })
    }

    function start(personId: string, account: string): Outcome<AuthenticatorKey> {
        const entry = entries.get(personId) ?? blank()
        if (entry.secret) return { status: 'refused', reason: 'failed' }
        const secret = generateTotpSecret(random)
        entry.pendingSecret = secret
        entries.set(personId, entry)
        changed()
        return { status: 'done', value: { secret, uri: otpauthUri({ issuer, account, secret }) } }
    }

    function confirmSetUp(personId: string, code: string): Outcome<{ backupCodes: string[] }> {
        const entry = entries.get(personId)
        if (entry?.secret) return { status: 'refused', reason: 'failed' }
        if (entry && isLockedOut(entry)) return { status: 'refused', reason: 'too-many-attempts' }
        const pending = entry?.pendingSecret
        if (!entry || !pending) return { status: 'refused', reason: 'invalid-code' }
        const verified = verifyTotp(pending, code, now(), { afterStep: -1 })
        if (!verified.ok) {
            fail(entry)
            changed()
            return { status: 'refused', reason: 'invalid-code' }
        }
        succeed(entry)
        delete entry.pendingSecret
        entry.secret = pending
        entry.lastStep = verified.step
        const backupCodes = issueBackupCodes(entry)
        changed()
        return { status: 'done', value: { backupCodes } }
    }

    function remove(personId: string, proof: SecondFactorProof): Outcome<void> {
        const checked = checkProof(personId, proof, false)
        if (!checked.ok) return { status: 'refused', reason: checked.reason }
        // Everything goes: the secret, any pending one, the replay floor and every backup code. The code just taken is the
        // session's fresh check, as the fake's route counts it (`sf`) and Clerk's `fva` does.
        entries.delete(personId)
        passed.set(personId, now())
        changed()
        return { status: 'done', value: undefined }
    }

    function regenerate(personId: string, proof: SecondFactorProof): Outcome<{ backupCodes: string[] }> {
        const checked = checkProof(personId, proof, false)
        const entry = entries.get(personId)
        if (!checked.ok || !entry) return { status: 'refused', reason: checked.ok ? 'failed' : checked.reason }
        const backupCodes = issueBackupCodes(entry)
        // The code just taken is the session's fresh check, as the fake's route counts it.
        passed.set(personId, now())
        changed()
        return { status: 'done', value: { backupCodes } }
    }

    /** Whether a sensitive change can start for the person now: `null` when it can, or why not. */
    function proofCanStart(personId: string): Refusal | null {
        const entry = entries.get(personId)
        if (!entry?.secret) return 'failed'
        return isLockedOut(entry) ? 'too-many-attempts' : null
    }

    function signInChallenge(personId: string): { factors: ('authenticator' | 'backup')[] } | null {
        const entry = entries.get(personId)
        if (!entry?.secret) return null
        return { factors: entry.codes.size > 0 ? ['authenticator', 'backup'] : ['authenticator'] }
    }

    function verifySignIn(
        personId: string,
        kind: 'authenticator' | 'backup',
        code: string,
    ): 'ok' | 'invalid-code' | 'too-many-attempts' {
        // As the fake's sign-in: a person with no authenticator is asked for nothing, so any proof is not looked at. The
        // world never gets here for one (it checks `signInChallenge` first), so the second step cannot sign anyone in alone.
        if (!entries.get(personId)?.secret) return 'ok'
        const checked = checkProof(personId, { code, kind }, true)
        if (checked.ok) {
            passed.set(personId, now())
            return 'ok'
        }
        // `failed` cannot happen for a person who has an authenticator; it is refused like a wrong code.
        return checked.reason === 'too-many-attempts' ? 'too-many-attempts' : 'invalid-code'
    }

    function currentCode(personId: string): string | null {
        const entry = entries.get(personId)
        const secret = entry?.secret ? base32Decode(entry.secret) : null
        if (!entry || !secret) return null
        const at = totpStep(now())
        // The current step's code, or the next one's when the current step's was already used.
        const step = Math.max(at, entry.lastStep + 1)
        return step > at + 1 ? null : hotp(secret, step)
    }

    function client(who: () => { id: string; email: string } | null): SecondFactorClient {
        const failed = { status: 'refused', reason: 'failed' } as const

        /** A sensitive change: its first answer is `confirm` or a refusal, never `done`. */
        async function challenge<T>(
            act: (personId: string, proof: SecondFactorProof) => Outcome<T>,
        ): Promise<SecondFactorChallenge<T>> {
            const confirm = async (proof: SecondFactorProof): Promise<SecondFactorOutcome<T>> => {
                // The person is read NOW: a continuation held past a sign-out or a switch of person acts on nobody.
                const user = who()
                if (!user) return failed
                const given = proof.code === undefined ? '' : boundedCode(proof.code)
                const outcome = act(
                    user.id,
                    proof.kind === undefined ? { code: given } : { code: given, kind: proof.kind },
                )
                return outcome.status === 'done' ? outcome : { status: 'refused', reason: outcome.reason }
            }
            const user = who()
            if (!user) return failed
            const cannot = proofCanStart(user.id)
            if (cannot) return { status: 'refused', reason: cannot }
            return { status: 'confirm', needs: ['code'], confirm, cancel: () => undefined }
        }

        return {
            read: async () => {
                const user = who()
                // Signed out has nothing set up (the simulated client would throw on a 401; a re-render must not).
                return user ? state(user.id) : NO_SECOND_FACTOR
            },
            startAuthenticator: async () => {
                const user = who()
                if (!user) return failed
                if (!reverify(user.id)) return start(user.id, user.email)
                // Past the reverification window: the password first, as the fake's `start` route asks.
                const withPassword = async (
                    proof: SecondFactorProof,
                ): Promise<SecondFactorOutcome<AuthenticatorKey>> => {
                    const again = who()
                    if (!again) return failed
                    if (proof.password !== simulatedPassword(again.id))
                        return { status: 'refused', reason: 'invalid-code' }
                    firstFactorAt.set(again.id, now())
                    return start(again.id, again.email)
                }
                return { status: 'confirm', needs: ['password'], confirm: withPassword, cancel: () => undefined }
            },
            confirmAuthenticator: async (code) => {
                const user = who()
                if (!user || typeof code !== 'string') return failed
                return confirmSetUp(user.id, boundedCode(code))
            },
            removeAuthenticator: () => challenge(remove),
            regenerateBackupCodes: () => challenge(regenerate),
            verify: () => challenge(verifyNow),
        }
    }

    /** A step-up: the person's code checked as any other, and their session passed a second factor now. */
    function verifyNow(personId: string, proof: SecondFactorProof): Outcome<void> {
        const checked = checkProof(personId, proof, false)
        if (!checked.ok) return { status: 'refused', reason: checked.reason }
        passed.set(personId, now())
        changed()
        return { status: 'done', value: undefined }
    }

    function backupCode(personId: string): string | null {
        const entry = entries.get(personId)
        if (!entry?.secret) return null
        const [first] = entry.codes
        return first === undefined ? null : formatBackupCode(first)
    }

    function setupCode(personId: string): string | null {
        const pending = entries.get(personId)?.pendingSecret
        return pending && base32Decode(pending) ? totpCode(pending, now()) : null
    }

    return {
        state,
        signInChallenge,
        verifySignIn,
        currentCode,
        backupCode,
        setupCode,
        passedAt: (personId) => passed.get(personId) ?? null,
        standIn(personId) {
            // A new session, as the fake's world sign-in writes one: nothing the last one passed carries over.
            firstFactorAt.set(personId, now())
            passed.delete(personId)
            if (entries.get(personId)?.secret) passed.set(personId, now())
            changed()
        },
        endSession(personId) {
            firstFactorAt.set(personId, now())
            if (passed.delete(personId)) changed()
        },
        client,
        subscribe(listener) {
            listeners.add(listener)
            return () => {
                listeners.delete(listener)
            }
        },
        reset() {
            entries.clear()
            passed.clear()
            changed()
        },
        forget(personId) {
            firstFactorAt.delete(personId)
            const had = entries.delete(personId)
            if (passed.delete(personId) || had) changed()
        },
    }
}
