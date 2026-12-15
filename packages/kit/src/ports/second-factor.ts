/**
 * The second-factor client port: what a person does in the browser to set up, remove and renew the second factor of
 * THEIR OWN account (an authenticator app, and the backup codes that stand in for it). Types only.
 *
 * It is a client port, beside the request-scoped `AuthPort` (./auth.ts), because enrolment is not something a server
 * can do for an identity provider that keeps its factors itself: the provider's own client API creates and checks a
 * code, and a server-side method would throw on half of it. `AuthPort` carries only what the server reads back,
 * `AuthUser.secondFactor`. The names are SSSB's (authenticator, backup codes, confirm), never a vendor's, so another
 * provider is one more implementation and nothing that uses the port changes.
 *
 * EVERY IMPLEMENTATION ACTS ONLY ON THE SIGNED-IN PERSON AND NAMES NO ACCOUNT: no method takes a person's id, so a
 * caller has no way to set up, remove or renew another person's factor, and an implementation must not read one from
 * anywhere (a request body, a header). Proving it is you again is part of the contract, through the `confirm` outcome.
 *
 * Three implementations share this shape: the real one over the provider's client
 * (`@sssb/kit/adapters/real/security-form`), the simulated one over the Simulator's routes
 * (`@sssb/kit/adapters/fake/second-factor-client`), and the static demo's, in its world's memory.
 */
import type { EnrolledFactor, SecondFactorState } from '../core/second-factor'

export type { EnrolledFactor, SecondFactorState }

/** A new authenticator secret, not yet confirmed: what the person adds to their app. */
export interface AuthenticatorKey {
    /** The secret as text, in base32 (`@sssb/kit/core/totp`), for a person who types it into their app. */
    secret: string
    /** The `otpauth://` URI the same secret is encoded in, for the QR code their app scans. */
    uri: string
}

/**
 * What a person gives to prove it is them again before a sensitive change. Each field is optional because an
 * outcome's `needs` says which are asked for.
 */
export interface SecondFactorProof {
    /** The account's password, when `needs` includes `'password'`. */
    password?: string
    /**
     * A one-time code, when `needs` includes `'code'` (from the authenticator app, or a backup code) or `'phone-code'`
     * (the code just texted to the person's phone).
     */
    code?: string
    /**
     * Which kind `code` is: `'authenticator'` (the default), `'backup'`, or `'phone'` (a texted code, only where `needs`
     * includes `'phone-code'`), for an implementation that cannot tell them apart by their shape.
     */
    kind?: 'authenticator' | 'backup' | 'phone'
}

/**
 * One thing a person may be asked to prove again: their password, a code from their authenticator app or a backup code
 * (`code`), or a code the implementation has just texted to the phone they hold as a second factor (`phone-code`).
 */
export type ProofNeeded = 'password' | 'code' | 'phone-code'

/**
 * How a call ends. `done` carries its result. `confirm` says the change needs the person to prove it is them first:
 * collect what `needs` names and call `confirm(proof)`, which is the call carried on and answers with the next
 * outcome (done, refused, or asking again); `cancel()` drops it. `refused` says why it did not happen: `invalid-code`
 * for a code that was wrong, expired or already used, `too-many-attempts` while the person is locked out after too many
 * wrong codes, `failed` for anything else.
 */
export type SecondFactorOutcome<T> =
    | { status: 'done'; value: T }
    | {
          status: 'confirm'
          needs: readonly ProofNeeded[]
          confirm(proof: SecondFactorProof): Promise<SecondFactorOutcome<T>>
          cancel(): void
      }
    | { status: 'refused'; reason: 'invalid-code' | 'too-many-attempts' | 'failed' }

/**
 * How a sensitive change (removing the authenticator, replacing the backup codes) begins: never `done`. The person is
 * always asked to prove it is them first, so a change cannot happen on a session alone, whatever the implementation;
 * `confirm(proof)` then answers with the full outcome. `refused` here is a change that cannot start at all
 * (`too-many-attempts` while locked out, `failed`).
 */
export type SecondFactorChallenge<T> =
    Extract<SecondFactorOutcome<T>, { status: 'confirm' }> | Extract<SecondFactorOutcome<T>, { status: 'refused' }>

/** The signed-in person's own second factor. */
export interface SecondFactorClient {
    /** What the person has set up now. */
    read(): Promise<SecondFactorState>
    /**
     * Begins adding an authenticator: a new secret, which is not set up until `confirmAuthenticator` accepts a code. A
     * person who already holds a second factor (a phone, or anything the provider counts as one) is asked to prove it
     * first, every time (`confirm`): a code from it, texted now, or an authenticator or backup code, so the client never
     * adds an app on a session alone that a later step-up would take (safeinsights/sssb#448). A person who holds none has
     * nothing more to prove than their session. `confirmAuthenticator` confirms only a secret this client's own
     * `startAuthenticator` created.
     */
    startAuthenticator(): Promise<SecondFactorOutcome<AuthenticatorKey>>
    /**
     * Finishes adding it with a code from the person's app, which proves the app holds the secret. The backup codes
     * come back here, shown once: a set the person has not seen is never kept by the screen.
     */
    confirmAuthenticator(code: string): Promise<SecondFactorOutcome<{ backupCodes: readonly string[] }>>
    /** Removes the authenticator. Backup codes go with the last factor, and codes issued before never work again. */
    removeAuthenticator(): Promise<SecondFactorChallenge<void>>
    /** Replaces the whole set of backup codes with a new one, shown once. */
    regenerateBackupCodes(): Promise<SecondFactorChallenge<{ backupCodes: readonly string[] }>>
    /**
     * Proves a second factor NOW, for a sensitive action the server asked a recent one for (a step-up:
     * `requireRecentSecondFactor`, `@sssb/kit/server-lib/second-factor`). Always a `confirm` first, never `done` on the
     * session alone: a code from the authenticator app or an unused backup code, and nothing else. Once it is taken the
     * session counts as having passed a second factor just now (`AuthUser.sessionSecondFactor` of zero minutes on the
     * next request), and the caller retries the action. Refused `failed` for a person with no
     * authenticator app set up (a phone factor cannot be asked for here; `requireRecentSecondFactor` sends them to set one
     * up).
     */
    verify(): Promise<SecondFactorChallenge<void>>
}
