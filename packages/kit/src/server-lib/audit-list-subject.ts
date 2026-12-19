import { type AbilitySubject, BASE_SUBJECT_TYPES } from '../core/abilities'
import type { AuditListSubjectOf, ServerAuditListSubjectOf } from '../core/audit-list'
import type { AuthUser } from '../ports/auth'

/**
 * The judgement behind `auditListSubjectFor` (./audit-list.ts), apart from where the seams come from, so the conformance
 * suite's `audit-seam` check judges an app's exports by the same rules when its server seam cannot load under Vitest
 * (`@sssb/kit/testing`, the `auditListSubject` option). Not a published subpath.
 *
 * An app may name the list's subject in ONE of two seam modules: the audit seam (`src/app-config/audit.ts`), which the
 * browser bundles too, or the server-only seam (`src/app-config/server.ts`), which may read the deployment's
 * parameters or the database, and so may answer with a promise. Both exporting one is refused: two answers to one
 * question, of which a reader could not tell which is the rule.
 */

const BASE_SUBJECTS: ReadonlySet<string> = new Set(BASE_SUBJECT_TYPES)

/** The two seam modules as loaded (or a stand-in for one): `undefined` for a module there is none of. */
export interface AuditListSubjectSeams {
    audit: unknown
    server: unknown
}

/** A module's `auditListSubject`, looked up rather than imported by name since an app need not export it. */
function exported(seam: unknown): unknown {
    if (typeof seam !== 'object' || seam === null) return undefined
    return 'auditListSubject' in seam ? (seam as Record<string, unknown>)['auditListSubject'] : undefined
}

/**
 * The subject a person's read of the list is authorized on: the app's `auditListSubject(user)`, from whichever seam
 * exports it, else `AuditEvent` on the session's org. Throws when both seams export one, when the export is not a
 * function, and when what it answers (awaited) is no plain object with a `type`, or names one of SSSB's subjects other
 * than `AuditEvent`: a subject anyone may read (`Notification` with the reader as owner, say) would open the trail to
 * all. The answer is a copy carrying the type just judged.
 */
export async function judgeAuditListSubject(seams: AuditListSubjectSeams, user: AuthUser): Promise<AbilitySubject> {
    const fromAudit = exported(seams.audit)
    const fromServer = exported(seams.server)
    if (fromAudit !== undefined && fromServer !== undefined)
        throw new Error(
            'SSSB: both the audit seam (src/app-config/audit.ts) and the server-only seam (src/app-config/server.ts) ' +
                'export auditListSubject: export it from one seam',
        )
    const where = fromServer === undefined ? "the audit seam's" : "the server-only seam's"
    const named = fromServer ?? fromAudit
    if (named === undefined) return { type: 'AuditEvent', orgId: user.orgSlug }
    if (typeof named !== 'function')
        throw new Error(`SSSB: ${where} auditListSubject is not a function of the session's user`)
    // Typed for the app (one of the two shapes); judged here as whatever it answers, since a cast or plain JavaScript
    // reaches this too.
    const subject: unknown = await (named as AuditListSubjectOf | ServerAuditListSubjectOf)(user)
    const type = typeof subject === 'object' && subject !== null ? (subject as { type?: unknown }).type : undefined
    if (typeof type !== 'string')
        throw new Error(`SSSB: ${where} auditListSubject returned no subject (an object with a type)`)
    const proto: unknown = Object.getPrototypeOf(subject)
    if (proto !== Object.prototype && proto !== null)
        throw new Error(
            `SSSB: ${where} auditListSubject returned a class instance: return a plain object, whose fields are its own`,
        )
    if (BASE_SUBJECTS.has(type) && type !== 'AuditEvent')
        throw new Error(
            `SSSB: ${where} auditListSubject names ${type}, one of SSSB's own subjects: name one of the app's, which its appAbilityRules grant to its admins`,
        )
    // A copy with the type just judged, so a getter cannot answer one type here and another to `authorize`.
    return { ...(subject as AbilitySubject), type } as AbilitySubject
}
