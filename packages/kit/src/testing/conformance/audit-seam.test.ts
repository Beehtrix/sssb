import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import type { AbilitySubject } from '../../core/abilities'
import type { AuthUser } from '../../ports/auth'
import { makeTestTmpDir } from '../tmp-dir'
import {
    auditSeam,
    appAuditVerbs,
    auditGroupLabelProblems,
    auditVerbLabelProblems,
    auditVerbsOfFile,
    outsiderAdmissions,
} from './audit-seam'

// The `audit-seam` check's judgements, on seams of every shape. Its reading of a real app's seam runs in each app's
// own conformance suite; neither SSSB app, nor the fixture, runs a fixed org source, so the loose subjects are here.

describe('the audit-seam check', () => {
    it("passes SSSB's own subject, whatever the org source", async () => {
        expect(await outsiderAdmissions((user) => ({ type: 'AuditEvent', orgId: user.orgSlug }))).toEqual([])
    })

    it('judges a restricted person an outsider only where the org source makes everyone one', async () => {
        // The fixture's Docket admits any member with standing to read, restricted ones included: fine under a
        // provider org source, where restricted is a member's role; the whole identity provider under a fixed one.
        const docket = (user: AuthUser): AbilitySubject => ({ type: 'Docket', orgId: user.orgSlug })
        expect(await outsiderAdmissions(docket, ['none'])).toEqual([])
        expect(await outsiderAdmissions(docket)).toEqual([
            'a person of role restricted in sssb-conformance-home may read the audit list (Docket)',
        ])
    })

    it("judges outsiders in the app's home org too, where a subject the app anchors there admits them", async () => {
        // A subject the app anchors to its home org itself, not to the session: an outsider placed elsewhere is
        // refused, and every person a fixed org source places in that home org is admitted.
        const anchored = (): AbilitySubject => ({ type: 'Docket', orgId: 'main' })
        expect(await outsiderAdmissions(anchored, ['restricted'])).toEqual([])
        expect(await outsiderAdmissions(anchored, ['restricted'], [{ orgSlug: 'main', role: 'restricted' }])).toEqual([
            'a person of role restricted in main may read the audit list (Docket)',
        ])
    })

    it('judges the home org with the role the source gives, so a staff-org home is no operator', async () => {
        // `steward` is the fixture's staff org. A fixed source handing out `none` there places nobody with the
        // operators' power; a restricted person placed there would wield it, and admit every subject.
        const trail = (user: AuthUser): AbilitySubject => ({ type: 'AuditEvent', orgId: user.orgSlug })
        expect(await outsiderAdmissions(trail, ['none', 'restricted'], [{ orgSlug: 'steward', role: 'none' }])).toEqual(
            [],
        )
        expect(await outsiderAdmissions(trail, [], [{ orgSlug: 'steward', role: 'restricted' }])).toEqual([
            'a person of role restricted in steward may read the audit list (AuditEvent)',
        ])
    })

    it('fails a subject that admits a person of role none or restricted', async () => {
        // Notification is self-only: its owner may read it, whoever they are, which is everyone here.
        const loose = (user: AuthUser): AbilitySubject => ({ type: 'Notification', ownerId: user.id })
        expect(await outsiderAdmissions(loose)).toEqual([
            'a person of role none in sssb-conformance-home may read the audit list (Notification)',
            'a person of role restricted in sssb-conformance-home may read the audit list (Notification)',
        ])
    })

    it('fails a subject the list refuses to read on', async () => {
        const refused = () => {
            throw new Error('names Notification')
        }
        expect(await outsiderAdmissions(refused)).toEqual([
            'auditListSubject is refused: names Notification',
            'auditListSubject is refused: names Notification',
        ])
    })

    it('fails a group with no label, or a label that is not plain text, in any locale', () => {
        const groups = { tickets: ['ticket.created'], people: ['membership.invited'] }
        expect(
            auditGroupLabelProblems(groups, {
                en: { auditGroups: { tickets: 'Tickets', people: 'People' } },
                es: { auditGroups: { tickets: 'Tiques {n}' } },
            }),
        ).toEqual([
            'es: auditGroups.tickets is not plain text',
            "es: auditGroups.people is missing (label each group in the app's catalog)",
        ])
        expect(auditGroupLabelProblems(undefined, { en: {} })).toEqual([])
    })
})

describe("the audit-seam check's verb labels (safeinsights/sssb#850)", () => {
    const labelled = { auditActions: { visit: { created: 'logged a visit', 'checked-in': 'checked in' } } }

    it('passes a dotted verb labelled by nesting, in every locale', () => {
        expect(auditVerbLabelProblems(['visit.created', 'visit.checked-in'], { en: labelled, es: labelled })).toEqual(
            [],
        )
    })

    it('fails a key that holds the dotted verb whole, which next-intl never resolves, naming the nested form', () => {
        const flat = { auditActions: { 'visit.created': 'logged a visit' } }
        expect(auditVerbLabelProblems(['visit.created'], { en: labelled, es: flat })).toEqual([
            'es: auditActions.visit.created is missing; next-intl reads each dot as a level, so label it as ' +
                '{"auditActions":{"visit":{"created":"…"}}}, not as one key "visit.created", which never resolves',
        ])
    })

    it('fails a label missing from one locale, a blank one, one that is not plain text, and a level that is text', () => {
        const problems = auditVerbLabelProblems(['visit.created'], {
            en: { auditActions: {} },
            es: { auditActions: { visit: { created: ' ' } } },
            fr: { auditActions: { visit: { created: 'a {count} visits' } } },
            de: { auditActions: { visit: 'visits' } },
        })
        expect(problems).toEqual([
            expect.stringMatching(/^en: auditActions\.visit\.created is missing; .*\{"created":"…"\}/),
            expect.stringMatching(/^es: auditActions\.visit\.created is missing/),
            'fr: auditActions.visit.created is not plain text',
            expect.stringMatching(/^de: auditActions\.visit\.created is missing/),
        ])
        expect(auditVerbLabelProblems(['created'], { en: { auditActions: { created: 'made' } } })).toEqual([])
    })

    it("asks no label of SSSB's own verbs, which the list reads from SSSB's catalog", () => {
        expect(auditVerbLabelProblems(['personal-data.exported'], { en: { auditActions: {} } })).toEqual([])
    })

    it('fails a verb that is not one, whose label the list never reads', () => {
        expect(auditVerbLabelProblems(['Visit Created'], { en: labelled })).toEqual([
            'Visit Created is not an audit verb (letters, digits and hyphens, in segments joined by dots)',
        ])
    })
})

describe("the audit-seam check's reading of AppAuditAction", () => {
    /** An app whose audit seam is `audit`, beside `extra` files of its src/app-config. */
    const app = (audit: string, extra: Record<string, string> = {}) => {
        const dir = makeTestTmpDir('sssb-audit-verbs-')
        mkdirSync(path.join(dir, 'src/app-config'), { recursive: true })
        writeFileSync(path.join(dir, 'src/app-config/audit.ts'), audit)
        for (const [file, text] of Object.entries(extra)) writeFileSync(path.join(dir, 'src/app-config', file), text)
        return dir
    }

    it('reads a union of string literals, never, a const list, and a re-export from another module', () => {
        expect(appAuditVerbs(app("export type AppAuditAction = 'visit.created' | 'visit.closed'\n"))).toEqual({
            verbs: ['visit.closed', 'visit.created'],
            problems: [],
        })
        expect(appAuditVerbs(app('export type AppAuditAction = never\n'))).toEqual({ verbs: [], problems: [] })
        const list = "export const VERBS = ['a.b', 'c'] as const\nexport type AppAuditAction = (typeof VERBS)[number]\n"
        expect(appAuditVerbs(app(list)).verbs).toEqual(['a.b', 'c'])
        const reexport = app("export type { AppAuditAction } from './verbs'\n", {
            'verbs.ts': "export type AppAuditAction = 'x.y'\n",
        })
        expect(appAuditVerbs(reexport)).toEqual({ verbs: ['x.y'], problems: [] })
    })

    it('fails a type whose verbs cannot be listed, a seam with no AppAuditAction, and an app with no seam', () => {
        const wide = appAuditVerbs(app("export type AppAuditAction = 'a.b' | `visit.${string}`\n"))
        expect(wide.verbs).toEqual(['a.b'])
        expect(wide.problems).toEqual([
            "src/app-config/audit.ts's AppAuditAction holds `visit.${string}`, not one verb: declare it as a union of " +
                "string literals, so the app's verbs can be listed and labelled",
        ])
        expect(appAuditVerbs(app('export type AppAuditAction = string\n')).problems).toEqual([
            expect.stringMatching(/AppAuditAction holds string, not one verb/),
        ])
        expect(appAuditVerbs(app('export type Other = never\n')).problems).toEqual([
            'src/app-config/audit.ts exports no AppAuditAction',
        ])
        expect(appAuditVerbs(makeTestTmpDir('sssb-audit-verbs-')).problems).toEqual([
            "no src/app-config/audit.ts, which declares the app's AppAuditAction",
        ])
    })

    it('reads a seam that is a directory, and one importing its verbs through a tsconfig alias', () => {
        const dir = makeTestTmpDir('sssb-audit-verbs-')
        mkdirSync(path.join(dir, 'src/app-config/audit'), { recursive: true })
        writeFileSync(path.join(dir, 'src/app-config/audit/index.ts'), "export type AppAuditAction = 'd.e'\n")
        expect(appAuditVerbs(dir)).toEqual({ verbs: ['d.e'], problems: [] })

        const seam = "import type { Verbs } from '@/domain/verbs'\nexport type AppAuditAction = Verbs\n"
        const aliased = app(seam)
        mkdirSync(path.join(aliased, 'src/domain'))
        writeFileSync(path.join(aliased, 'src/domain/verbs.ts'), "export type Verbs = 'v.a' | 'v.b'\n")
        // Unresolved, the import is `any`: named as such, never passed.
        expect(appAuditVerbs(aliased).problems).toEqual([
            expect.stringMatching(/AppAuditAction could not be resolved: an import of the seam's did not resolve/),
        ])
        const options = {
            module: 'esnext',
            moduleResolution: 'bundler',
            baseUrl: '.',
            paths: { '@/*': ['./src/*'] },
        }
        writeFileSync(
            path.join(aliased, 'tsconfig.json'),
            JSON.stringify({ compilerOptions: options, include: ['src'] }),
        )
        expect(appAuditVerbs(aliased)).toEqual({ verbs: ['v.a', 'v.b'], problems: [] })
        // A solution tsconfig, its options in the referenced project that includes the seam.
        writeFileSync(
            path.join(aliased, 'tsconfig.json'),
            JSON.stringify({ files: [], references: [{ path: './tsconfig.app.json' }] }),
        )
        writeFileSync(
            path.join(aliased, 'tsconfig.app.json'),
            JSON.stringify({ compilerOptions: { ...options, composite: true }, include: ['src'] }),
        )
        expect(appAuditVerbs(aliased)).toEqual({ verbs: ['v.a', 'v.b'], problems: [] })
    })

    it('fails the conformance test itself on a seam whose verbs cannot be listed, before it reads a catalog', async () => {
        const test =
            auditSeam.tests['every audit verb of the app’s has a plain label, nested by its dots, in every locale']!
        const wide = app('export type AppAuditAction = `visit.${string}`\n')
        await expect(Promise.resolve(test({ appDir: wide }))).rejects.toThrow(/reading AppAuditAction/)
    })

    it("reads SSSB's fixture, whose seam is test-fixture/app-config/audit.ts", () => {
        const fixture = path.resolve(import.meta.dirname, '../../../test-fixture')
        expect(appAuditVerbs(fixture)).toEqual({ verbs: ['docket.created', 'docket.flagged'], problems: [] })
        expect(auditVerbsOfFile(path.join(fixture, 'app-config/audit.ts')).verbs).toHaveLength(2)
    })
})
