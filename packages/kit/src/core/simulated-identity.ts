/**
 * The simulated identity provider's rules, shared by the server's fake (`../adapters/fake/second-factor-store.ts`,
 * `../server-lib/simulated-second-factor.ts`) and the static demo's twin (`../demo-static/second-factors.ts`), so the
 * two hosts of the simulated world cannot drift. PURE TypeScript. INTERNAL: no `exports` entry.
 *
 * They are SSSB's model of the identity provider, not its measured behaviour: Clerk's lockout and reverification are
 * instance settings, and cutover row `auth-second-factor` asks for what a live instance does.
 */

/** How many wrong second-factor codes in a row a person may give before they are locked out. */
export const MAX_FAILED_ATTEMPTS = 5

/** How long a lockout lasts, in milliseconds. */
export const LOCKOUT_MS = 5 * 60_000

/**
 * How long after its last first-factor check (sign-in or password) a session of a person with no second factor may set
 * one up without proving it is them again, in minutes: Clerk's reverification window, 10 minutes by default (the
 * `second-factor` guide topic). The server's simulated world takes another from `SIMULATED_REVERIFICATION_MINUTES`; the
 * static demo keeps this one.
 */
export const DEFAULT_REVERIFICATION_MINUTES = 10

/**
 * The password a simulated person's account has, for the one place the simulated world asks for it: proving it is them
 * again before a set-up, once the session's last first-factor check is past the window. Signing in asks for none (the simulated
 * world signs anyone in with one click), so it guards nothing: it is there so the reverification step can be walked,
 * and the demo fill types it.
 */
export function simulatedPassword(personId: string): string {
    return `${personId}-password`
}

/**
 * Whether a session must prove it is the person again before a set-up: its last check of the person's first factor
 * (sign-in or a password, whichever is later; epoch milliseconds, or undefined when it says none) is older than
 * `windowMinutes`. A session that names no check is asked.
 */
export function reverificationDue(lastCheckMs: number | undefined, nowMs: number, windowMinutes: number): boolean {
    return lastCheckMs === undefined || nowMs - lastCheckMs > windowMinutes * 60_000
}
