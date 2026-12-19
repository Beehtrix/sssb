import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { APP_SLUG } from '@sssb/app-config/identity'
import type { SeedPerson } from '@sssb/app-config/seed'
import { SignJWT } from 'jose'
import { cookies } from 'next/headers'
import { writeFileAtomicSync } from './atomic-write'
import { dataDir } from './data-dir'
import { readSimulatorState, writeViewpointCookie } from './simulator'

/**
 * The fake identity provider's session cookie: how a simulated sign-in is written, shared by the checked sign-ins
 * of ./auth.ts (`devSignIn`, and `acceptInvite`, which signs in a person who did not exist before, or an existing
 * account under `devSignIn`'s second-step rule), the simulated world's own controls (./world-sign-in.ts), and
 * `setActiveOrg`, which keeps the session's own person. INTERNAL: no `exports` entry, so an app writes a session only
 * through those exported functions and a demo preset's replay (`@sssb/kit/server-lib/demo-presets`), never directly.
 */
export const SESSION_COOKIE = `${APP_SLUG}_session`
export const SESSION_ISSUER = `${APP_SLUG}-fake-auth`

/** Now, in whole epoch seconds: the `sf` claim's unit, as a JWT's `iat`. */
export function nowSeconds(): number {
    return Math.floor(Date.now() / 1000)
}

/** Stable per-checkout signing secret so dev sessions survive restarts. Never used in real mode. */
export function sessionSecret(): Uint8Array {
    const file = path.join(dataDir('auth'), 'dev-secret')
    if (!existsSync(file)) writeFileAtomicSync(file, randomBytes(32).toString('hex'), { mode: 0o600 })
    return new TextEncoder().encode(readFileSync(file, 'utf8'))
}

/**
 * Resolve the person's membership for `activeOrgSlug`, falling back to their first membership when
 * the slug isn't (or is no longer) one they belong to; undefined for a person with no membership at all.
 */
export function resolveMembership(person: SeedPerson, activeOrgSlug: string) {
    return person.memberships.find((m) => m.orgSlug === activeOrgSlug) ?? person.memberships[0]
}

/**
 * Which simulated session a cookie belongs to: its id (the `sid` claim, Clerk's own claim's twin) and when it began
 * (`sst`, epoch seconds), read back as `AuthUser.session`. A sign-in starts a new one ({@link newSession}); a rewrite of
 * the cookie for the same session (an org switch, a step-up) carries it over, as Clerk's session outlives both.
 */
export interface SimulatedSession {
    id: string
    startedAt: number
}

/** A new simulated session: a random id, begun now. */
function newSession(): SimulatedSession {
    return { id: `sess_sim_${randomBytes(12).toString('hex')}`, startedAt: nowSeconds() }
}

/**
 * Writes the session cookie: the person, the org they act in, which session it is (`session`, a new one unless the
 * caller carries one over), and, when this session passed a second factor, when it did (`secondFactorAt`, epoch
 * seconds, the `sf` claim): the fake's twin of Clerk's `fva`, read back as `AuthUser.sessionSecondFactor`. A rewrite
 * for the same session carries it over (an org switch) or sets it to now (a step-up the session just passed,
 * `markSessionSecondFactorPassed` in ./auth.ts); a new sign-in writes it only when a second factor was passed then.
 * `firstFactorAt` (the `ff` claim, epoch seconds) is when the session last proved the person's password, for the
 * reverification window (`markSessionPasswordPassed` in ./auth.ts): the first factor's half of `fva`, which never counts
 * as a second factor. A rewrite carries it over too.
 */
export async function writeSession(
    personId: string,
    orgSlug: string,
    secondFactorAt?: number,
    session: SimulatedSession | null = newSession(),
    firstFactorAt?: number,
): Promise<void> {
    const token = await new SignJWT({
        org: orgSlug,
        // `null` is a cookie written before sessions had ids, rewritten as it was: no new session, no new window.
        ...(session === null ? {} : { sid: session.id, sst: session.startedAt }),
        ...(secondFactorAt === undefined ? {} : { sf: secondFactorAt }),
        ...(firstFactorAt === undefined ? {} : { ff: firstFactorAt }),
    })
        .setProtectedHeader({ alg: 'HS256' })
        .setSubject(personId)
        .setIssuer(SESSION_ISSUER)
        .setIssuedAt()
        .setExpirationTime('7d')
        .sign(sessionSecret())
    const jar = await cookies()
    jar.set(SESSION_COOKIE, token, { httpOnly: true, sameSite: 'lax', path: '/' })
}

/**
 * Signs `person` in, with NO check of any kind: the caller has already decided they may be, and says whether a second
 * factor was passed on the way (`secondFactorPassed`, the `sf` claim; left out, the session has passed none). Restores the person's
 * remembered active org (Simulator continuity) when it's still one they belong to, else falls back to their first
 * membership; also sets the viewpoint cookie so the Simulator panel's "whose world am I looking at" follows this
 * sign-in. (Cross-tenant hopping is picking a person whose home tenant differs: the person IS the site you're
 * inhabiting.)
 */
export async function startSession(person: SeedPerson, options: { secondFactorPassed?: boolean } = {}): Promise<void> {
    const remembered = readSimulatorState().people[`person:${person.id}`]?.activeOrgSlug
    const orgSlug = resolveMembership(person, remembered ?? '')?.orgSlug ?? ''
    await writeSession(person.id, orgSlug, options.secondFactorPassed === true ? nowSeconds() : undefined)
    await writeViewpointCookie(`person:${person.id}`)
}
