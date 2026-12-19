import type { ProofNeeded, SecondFactorClient, SecondFactorOutcome, SecondFactorProof } from '../ports/second-factor'

/**
 * ONE table of reverification scenarios, which three second-factor clients must walk the same way: the simulated one
 * over the fake's routes (`../server-lib/simulated-second-factor.test.ts`), the real one over a Clerk whose rule is
 * modelled (`./real/security-form.test.tsx`), and the static demo's twin (`../demo-static/second-factors.test.ts`). Test-only (its name keeps it out of the package and out of Vitest's
 * collection).
 *
 * THE EXPECTATIONS ARE SSSB'S MODEL OF CLERK, NOT CLERK'S MEASURED BEHAVIOUR: once the session's last check of the
 * person's strongest factor (a code for a person with an app; the first factor, sign-in or password, for one with none)
 * is older than the reverification window (10 minutes by default), Clerk asks for a fresh one before `createTOTP`,
 * `disableTOTP` and `createBackupCode`, and a check passed refreshes the session's at its level. SSSB's real screen also
 * asks a code itself before every removal and renewal, which refreshes it, so the window changes only a set-up, a
 * set-up after a removal included (the code does not refresh the first factor's check). Cutover row `auth-second-factor` asks
 * for these levels on a live instance; once recorded, the rows here follow what was recorded, and the fake with them.
 */

/** How old the session's last check is: inside the window, or past it. */
export const SESSION_AGE_MINUTES = { inside: 5, outside: 11 } as const

export interface ReverificationScenario {
    /** What the person has set up: an authenticator app (and its backup codes), or no second factor at all. */
    person: 'authenticator' | 'none'
    age: keyof typeof SESSION_AGE_MINUTES
    /** `remove, then set up`: a removal, then a set-up in the same session, the first factor's check unchanged. */
    action: 'set up' | 'remove' | 'renew' | 'remove, then set up'
    /** What the client asks for, step by step, before the change is done: each step's `needs`. */
    asks: readonly (readonly ProofNeeded[])[]
}

export const REVERIFICATION_SCENARIOS: readonly ReverificationScenario[] = [
    { person: 'none', age: 'inside', action: 'set up', asks: [] },
    { person: 'none', age: 'outside', action: 'set up', asks: [['password']] },
    { person: 'authenticator', age: 'inside', action: 'remove', asks: [['code']] },
    { person: 'authenticator', age: 'outside', action: 'remove', asks: [['code']] },
    { person: 'authenticator', age: 'inside', action: 'renew', asks: [['code']] },
    { person: 'authenticator', age: 'outside', action: 'renew', asks: [['code']] },
    // The removal's code is a second factor's check: the set-up after it is measured from the first factor's, as Clerk
    // measures a person with no second factor's.
    { person: 'authenticator', age: 'inside', action: 'remove, then set up', asks: [['code']] },
    { person: 'authenticator', age: 'outside', action: 'remove, then set up', asks: [['code'], ['password']] },
]

/** A scenario's name, for `it.each`. */
export function scenarioName({ person, age, action }: ReverificationScenario): string {
    return `${action}, a person with ${person === 'none' ? 'no second factor' : 'an authenticator'}, ${age} the window`
}

/**
 * Walks a scenario's action on `client`, answering each `confirm` with the proof `proofFor` gives for what it asks, and
 * says what was asked, step by step, and how it ended. At most four steps: a client that keeps asking fails the row.
 */
export async function walk(
    client: SecondFactorClient,
    action: ReverificationScenario['action'],
    proofFor: (needs: readonly ProofNeeded[]) => SecondFactorProof,
): Promise<{ asked: ProofNeeded[][]; ended: SecondFactorOutcome<unknown>['status'] }> {
    if (action === 'remove, then set up') {
        const removed = await walk(client, 'remove', proofFor)
        if (removed.ended !== 'done') return removed
        const setUp = await walk(client, 'set up', proofFor)
        return { asked: [...removed.asked, ...setUp.asked], ended: setUp.ended }
    }
    let outcome: SecondFactorOutcome<unknown> =
        action === 'set up'
            ? await client.startAuthenticator()
            : action === 'remove'
              ? await client.removeAuthenticator()
              : await client.regenerateBackupCodes()
    const asked: ProofNeeded[][] = []
    while (outcome.status === 'confirm' && asked.length < 4) {
        asked.push([...outcome.needs])
        outcome = await outcome.confirm(proofFor(outcome.needs))
    }
    return { asked, ended: outcome.status }
}
