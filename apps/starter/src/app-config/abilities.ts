import type { AbilityAction, AbilityActor, AbilitySubject, NonSessionAdministration } from '@sssb/kit/core/abilities'

/**
 * The APP's authorization extension (the seam side of @sssb/kit/core/abilities.ts). The framework
 * owns the base subjects and the deny-by-default switch; this app registers ONE subject and its rules.
 * PURE TypeScript, same as core.
 */

/** The subject types this app adds on top of the framework's BaseSubjectType. */
export type AppSubjectType = 'Item'

/**
 * App-specific fields merged into the framework's AbilitySubject (`AbilitySubject = AppSubjectFields & { … }`).
 * This app has NONE: every one of its subjects is scoped by the framework's own `orgId`, so there is nothing
 * to add, and `Record<never, never>` says so. An app with fields declares them here as an interface or a type.
 */
export type AppSubjectFields = Record<never, never>

/**
 * The credential kinds, beyond SSSB's own, by which a PERSON or a MACHINE can reach this app (composed
 * into @sssb/kit/core/abilities' `PersonCredentialKind` / `MachineCredentialKind`; SSSB's are `session`,
 * `inbound-email` and `service-key`). This app adds none. An app with personal API tokens registers its
 * token kind as a person credential; one with a CI identity, that as a machine credential.
 */
export type AppPersonCredentialKind = never
export type AppMachineCredentialKind = never

/**
 * The designated staff/operator org slug. ACTIVE membership in this org grants the `manageAll`
 * ability-layer superpower (derived in @sssb/kit/authz/authorize.ts). Give the operators a team of their own, apart
 * from every customer's: in it everyone with standing may manage everything in its tenant. It is one ordinary org WITHIN
 * a tenant: staff powers stop at the tenant boundary and NEVER cross tenants (SSSB's guide, topic `teams-and-audit`).
 * WHICH org is the operator org is an app choice, so it lives here; it must name a real seed org (`src/seed`).
 */
export const staffOrgSlug = 'platform'

/**
 * The app-subject anchor extras for the non-throwing UI gate (canInActiveOrg). This app adds no
 * subject fields, so there is nothing to anchor — the framework's own `orgId` anchor is enough, and
 * the injected anchor is ignored. (The parameter stays because the framework calls it with one.)
 */
export function anchorSubjectExtras(anchor: string): AppSubjectFields {
    void anchor // nothing to anchor: this app registers no subject fields of its own
    return {}
}

/**
 * The app's per-subject rules, invoked by @sssb/kit/core/abilities.ts's `default:` case (deny by default).
 * `sameOrg` is injected by core so "the subject is org-scoped AND its org is the acting org" is
 * defined once.
 * - Item: read = sameOrg; create|update|delete = !restricted && sameOrg.
 */
export function appAbilityRules(
    actor: AbilityActor,
    action: AbilityAction,
    subject: AbilitySubject,
    { sameOrg }: { sameOrg: (subject: AbilitySubject) => boolean },
): boolean {
    switch (subject.type) {
        case 'Item':
            if (action === 'read') return sameOrg(subject)
            if (action === 'create' || action === 'update' || action === 'delete') {
                return !actor.restricted && sameOrg(subject)
            }
            return false
        default:
            // Deny by default: an app subject added here without a rule is denied.
            return false
    }
}

/**
 * The app's rules for MACHINE actors (@sssb/kit/core/abilities `MachineActor` — a caller that is not a
 * person: a CI identity, an integration). This app grants machines nothing, so every machine is denied
 * every app subject; this function is the off switch. To let one in, switch on `subject.type` and the
 * machine's `actor.credential.kind` here, the way `appAbilityRules` does for people.
 */
export function appMachineAbilityRules(): boolean {
    return false
}

/**
 * The framework's session-only subjects (inviting members, changing the org, managing webhook endpoints,
 * accepting terms) take a browser SESSION. Here an app may widen one of them to a non-session person
 * credential (a personal API token, say; never an inbound email). This app widens none.
 */
export const nonSessionAdministration: NonSessionAdministration = {}
