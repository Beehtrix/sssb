import { existsSync } from 'node:fs'
import path from 'node:path'
import { expect } from 'vitest'
import enFramework from '../../i18n/messages/en.json'
import esFramework from '../../i18n/messages/es.json'
import { authorize } from '../../authz/authorize'
import type { AbilitySubject } from '../../core/abilities'
import { LOCALES, type Locale } from '../../core/locale'
import { auditVerbGroupProblems, seamAuditVerbGroups } from '../../core/audit-list'
import { composeMessages, type MessageTree } from '../../i18n/messages'
import type { AuthUser } from '../../ports/auth'
import { ForbiddenError } from '../../ports/errors'
import { auditListSubjectFor } from '../../server-lib/audit-list'
import type { CheckImpl } from './types'

/**
 * `audit-seam`: the audit list's optional seam exports (`src/app-config/audit.ts`, safeinsights/sssb#473) do what the
 * list needs of them. An app that exports neither passes.
 *
 * - `auditVerbGroups`: group ids of the app's own (none of SSSB's), each listing audit verbs, each verb in one group;
 * - every group labelled `auditGroups.<id>`, as plain text, in every locale the app ships;
 * - `auditListSubject`: never one of SSSB's subjects but `AuditEvent`, and refusing a person with no grant of the app's:
 *   a person of role `none`, and a `restricted` one too unless the app's `params.auth.orgSource` is `provider` (so
 *   also when it is absent, mistyped or cannot be read), since a fixed org source places every person of the identity
 *   provider so; each in an org of nobody's, and in the app's `params.auth.homeOrgSlug` with the role the source gives
 *   (`defaultRole`, `none` when left out). A subject that admits them opens the trail to everyone the provider knows.
 *   Under a provider org source `restricted` is a member's role, which an app may choose to admit.
 *
 * An app subject named like one of SSSB's (an `AuditEvent` of the app's own) is refused before this runs: the kit does
 * not compile against such a seam (`@sssb/kit/core/abilities`).
 */
export const auditSeam: CheckImpl = {
    tests: {
        "the app's verb groups are well formed": () => {
            expect(auditVerbGroupProblems(seamAuditVerbGroups()), "src/app-config/audit.ts's auditVerbGroups").toEqual(
                [],
            )
        },
        'every group of the app’s has a plain label in every locale': async () => {
            const { loadAppMessages } = await import('@sssb/app-config/messages')
            const framework: Readonly<Record<Locale, MessageTree>> = { en: enFramework, es: esFramework }
            const catalogs = Object.fromEntries(
                await Promise.all(
                    LOCALES.map(
                        async (locale) =>
                            [
                                locale,
                                composeMessages({ framework: framework[locale], app: await loadAppMessages(locale) }),
                            ] as const,
                    ),
                ),
            )
            expect(auditGroupLabelProblems(seamAuditVerbGroups(), catalogs)).toEqual([])
        },
        "the app's auditListSubject admits no one the app has not granted": async ({ appDir }) => {
            const file = path.join(appDir, 'config/params.ts')
            const loaded = existsSync(file) ? ((await import(/* @vite-ignore */ file)) as ParamsModule) : {}
            const auth = loaded.params?.auth
            const roles = auth?.orgSource === 'provider' ? (['none'] as const) : OUTSIDER_ROLES
            // Where a fixed org source places everyone, as well as an org of nobody's: a subject anchored to the home
            // org by the app itself, rather than to the session, is judged where it would admit. There, only with the
            // role the source gives (its `defaultRole`, `none` when left out): a home org that is the staff org gives
            // a `restricted` person the operators' power, which a source handing out `none` never places anyone with.
            const homeRole: OutsiderRole = auth?.defaultRole === 'restricted' ? 'restricted' : 'none'
            const homes =
                typeof auth?.homeOrgSlug === 'string' && auth.homeOrgSlug !== ''
                    ? [{ orgSlug: auth.homeOrgSlug, role: homeRole }]
                    : []
            expect(outsiderAdmissions(auditListSubjectFor, roles, homes)).toEqual([])
        },
    },
}

interface ParamsModule {
    params?: { auth?: { orgSource?: unknown; homeOrgSlug?: unknown; defaultRole?: unknown } }
}

/** The roles a fixed org source gives every person of the identity provider, granted nothing by the app. */
const OUTSIDER_ROLES = ['none', 'restricted'] as const
type OutsiderRole = (typeof OUTSIDER_ROLES)[number]

/** What looks like a message and is not plain text: an ICU argument or escape's brace, or a rich-text tag. */
const NOT_PLAIN = /[{}]|<\/?[A-Za-z][\w-]*\s*\/?>/

/** The app's groups whose label is missing, or not plain text, in one of `catalogs` (locale to merged catalog). */
export function auditGroupLabelProblems(groups: unknown, catalogs: Readonly<Record<string, MessageTree>>): string[] {
    if (typeof groups !== 'object' || groups === null) return []
    const problems: string[] = []
    for (const id of Object.keys(groups)) {
        for (const [locale, catalog] of Object.entries(catalogs)) {
            const namespace = catalog['auditGroups']
            const label = typeof namespace === 'object' ? namespace[id] : undefined
            if (typeof label !== 'string' || label.trim() === '')
                problems.push(`${locale}: auditGroups.${id} is missing (label each group in the app's catalog)`)
            else if (NOT_PLAIN.test(label)) problems.push(`${locale}: auditGroups.${id} is not plain text`)
        }
    }
    return problems
}

/**
 * A person of the identity provider whom the app has granted nothing, placed in `orgSlug`, as favourable as a stranger
 * can be: a verified address, a second factor set up and passed just now.
 */
function outsider(role: OutsiderRole, orgSlug: string): AuthUser {
    return {
        id: `sssb-conformance-${role}`,
        name: 'A Stranger',
        email: `sssb-conformance-${role}@example.test`,
        emailVerified: true,
        secondFactor: { factors: ['authenticator', 'phone'], backupCodes: true },
        sessionSecondFactor: { ageMinutes: 0 },
        role,
        locale: 'en',
        tenantSlug: 'sssb-conformance-tenant',
        orgSlug,
        restricted: true,
    }
}

/** An org no app names, besides the app's home org. */
const NOBODYS_ORG = 'sssb-conformance-home'

/**
 * Who, with no grant of the app's, the list's subject admits, one line each; empty when it admits none: each of `roles`
 * (by default `none` and `restricted`) placed in an org of nobody's, and each of `homes` (the app's home org under a
 * fixed org source, with the role that source gives). `subjectFor` is `auditListSubjectFor`, which refuses an app
 * subject that names one of SSSB's.
 */
export function outsiderAdmissions(
    subjectFor: (user: AuthUser) => AbilitySubject,
    roles: readonly OutsiderRole[] = OUTSIDER_ROLES,
    homes: readonly { orgSlug: string; role: OutsiderRole }[] = [],
): string[] {
    const admitted: string[] = []
    const placed = [...roles.map((role) => ({ role, orgSlug: NOBODYS_ORG })), ...homes]
    for (const { role, orgSlug } of placed) {
        const user = outsider(role, orgSlug)
        let subject: AbilitySubject
        try {
            subject = subjectFor(user)
        } catch (error) {
            admitted.push(`auditListSubject is refused: ${error instanceof Error ? error.message : String(error)}`)
            continue
        }
        try {
            authorize(user, user.orgSlug, 'read', subject)
            admitted.push(`a person of role ${role} in ${orgSlug} may read the audit list (${subject.type})`)
        } catch (error) {
            if (!(error instanceof ForbiddenError)) throw error
        }
    }
    return admitted
}
