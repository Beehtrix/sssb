import { existsSync } from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { expect } from 'vitest'
import enFramework from '../../i18n/messages/en.json'
import esFramework from '../../i18n/messages/es.json'
import { authorize } from '../../authz/authorize'
import type { AbilitySubject } from '../../core/abilities'
import { LOCALES, type Locale } from '../../core/locale'
import { isAuditVerb, isFrameworkAuditAction } from '../../core/audit'
import { auditVerbGroupProblems, seamAuditVerbGroups } from '../../core/audit-list'
import { composeMessages, type MessageTree } from '../../i18n/messages'
import type { AuthUser } from '../../ports/auth'
import { ForbiddenError } from '../../ports/errors'
import { type AuditListSubjectSeams, judgeAuditListSubject } from '../../server-lib/audit-list-subject'
import { serverSeamMayExport } from './server-seam-source'
import type { CheckContext, CheckImpl } from './types'

/**
 * `audit-seam`: the audit list's optional seam exports (`src/app-config/audit.ts`, safeinsights/sssb#473) do what the
 * list needs of them. An app that exports neither passes.
 *
 * - `auditVerbGroups`: group ids of the app's own (none of SSSB's), each listing audit verbs, each verb in one group;
 * - every group labelled `auditGroups.<id>`, as plain text, in every locale the app ships;
 * - every verb of `AppAuditAction` labelled `auditActions.<verb>`, as plain text, in every locale the app ships, nested
 *   by its dots as next-intl reads a key (`visit.created` is `{ "auditActions": { "visit": { "created": … } } }`; a
 *   key with the dot in it never resolves), safeinsights/sssb#850. The verbs are read from the seam's type with
 *   TypeScript, since the type is all the seam holds of them;
 * - `auditListSubject`, from the audit seam or the server-only seam (`src/app-config/server.ts`), never both: never one
 *   of SSSB's subjects but `AuditEvent`, and refusing a person with no grant of the app's:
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
            expect(auditGroupLabelProblems(seamAuditVerbGroups(), await composedCatalogs())).toEqual([])
        },
        'every audit verb of the app’s has a plain label, nested by its dots, in every locale': async ({ appDir }) => {
            const { verbs, problems } = appAuditVerbs(appDir)
            expect(problems, "reading AppAuditAction from the app's audit seam").toEqual([])
            expect(auditVerbLabelProblems(verbs, await composedCatalogs())).toEqual([])
        },
        "the app's auditListSubject admits no one the app has not granted": async (context) => {
            const { appDir } = context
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
            const seams = await listSubjectSeams(context)
            expect(await outsiderAdmissions((user) => judgeAuditListSubject(seams, user), roles, homes)).toEqual([])
        },
    },
}

/** Each locale the app ships, to its catalog merged over the framework's, as the list reads labels from it. */
async function composedCatalogs(): Promise<Record<string, MessageTree>> {
    const { loadAppMessages } = await import('@sssb/app-config/messages')
    const framework: Readonly<Record<Locale, MessageTree>> = { en: enFramework, es: esFramework }
    return Object.fromEntries(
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
}

/**
 * The seams the list's subject is read from, as the server reads them: the audit seam, and the server-only seam when it
 * loads. An app's server seam often imports its registry, and so `server-only`, which refuses to load under Vitest:
 * then the suite's `auditListSubject` option stands in for its export when the app passes one. Without the option, a
 * seam whose source declares or exports `auditListSubject` fails the check (its subject would go unjudged); one whose
 * source names none leaves the audit seam's export to be judged alone.
 */
async function listSubjectSeams(context: CheckContext): Promise<AuditListSubjectSeams> {
    const audit: unknown = await import('@sssb/app-config/audit')
    let server: unknown
    try {
        server = await import('@sssb/app-config/server')
    } catch {
        const given = context.auditListSubject
        if (given === undefined && serverSeamMayExport(context.appDir, 'auditListSubject')) {
            throw new Error(
                'the server seam (src/app-config/server.ts) could not load under Vitest and exports auditListSubject, ' +
                    "so the check cannot judge it: pass the suite's auditListSubject option (the same function, over " +
                    'your fakes) or opt the check out with a reason',
            )
        }
        server = given === undefined ? undefined : { auditListSubject: given.value }
    }
    return { audit, server }
}

/**
 * Where an app keeps its audit seam: an app's `src/app-config`, or the `app-config` of SSSB's fixture, as a module or as
 * a directory's index (both resolve `@sssb/app-config/audit`).
 */
const AUDIT_SEAM_FILES = [
    'src/app-config/audit.ts',
    'src/app-config/audit/index.ts',
    'app-config/audit.ts',
    'app-config/audit/index.ts',
]

/**
 * The verbs of the app's `AppAuditAction`, read from its audit seam's type with TypeScript, and what kept any from
 * being read: no seam file, no such export, or a type that is not `never` or a union of string literals (`string`, a
 * template literal), whose verbs no check can list.
 */
export function appAuditVerbs(appDir: string): { verbs: string[]; problems: string[] } {
    const relative = AUDIT_SEAM_FILES.find((file) => existsSync(path.join(appDir, file)))
    if (relative === undefined) {
        return { verbs: [], problems: [`no ${AUDIT_SEAM_FILES[0]}, which declares the app's AppAuditAction`] }
    }
    return auditVerbsOfFile(path.join(appDir, relative), relative)
}

/**
 * `appAuditVerbs`, for one seam file; `shown` is how the file is named in a problem.
 *
 * The seam is read alone first, none of its imports followed, and the answer taken from there when the type is decided
 * in that file ({@link decidedInFile}), as an app's verbs usually are: a union of literals or a `const` list. Only a
 * type that reaches past the file is read from the app's program, every module the seam imports and theirs in turn:
 * thousands of files once the seam imports the kit, which the TypeScript compiler takes seconds to load, and many times
 * that under a coverage run (safeinsights/sssb#1063).
 */
export function auditVerbsOfFile(file: string, shown: string = file): { verbs: string[]; problems: string[] } {
    // The app's own module settings, so an alias (`@/…`) in an import of the seam resolves as it does in the app.
    const parsed = projectOf(file)
    const options: ts.CompilerOptions = {
        ...(parsed?.options ?? { module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler }),
        noEmit: true,
        types: [],
        skipLibCheck: true,
    }
    const alone = ts.createProgram({ rootNames: [file], options: { ...options, noResolve: true } })
    const local = exportedAuditAction(alone, file)
    const seam = alone.getSourceFile(file)
    if (local && seam && decidedInFile(alone.getTypeChecker(), local, seam)) {
        return verbsOf(alone.getTypeChecker(), local, shown)
    }
    // The project's declaration files too, where a verb type may be declared globally.
    const declarations = (parsed?.fileNames ?? []).filter((name) => name.endsWith('.d.ts'))
    // What the seam alone read (it and the default library) is parsed already, under the same options.
    const host = ts.createCompilerHost(options)
    const parse = host.getSourceFile.bind(host)
    host.getSourceFile = (name, ...rest) => alone.getSourceFile(name) ?? parse(name, ...rest)
    const program = ts.createProgram({ rootNames: [file, ...declarations], options, host })
    const exported = exportedAuditAction(program, file)
    if (!exported) return { verbs: [], problems: [`${shown} exports no AppAuditAction`] }
    return verbsOf(program.getTypeChecker(), exported, shown)
}

/** The seam module's `AppAuditAction` export in `program`, if it has one. */
function exportedAuditAction(program: ts.Program, file: string): ts.Symbol | undefined {
    const source = program.getSourceFile(file)
    const checker = program.getTypeChecker()
    const seam = source && checker.getSymbolAtLocation(source)
    return seam && checker.getExportsOfModule(seam).find((symbol) => symbol.name === 'AppAuditAction')
}

/**
 * The syntax a seam may decide its own verbs with: literals and their unions, `never` and `string` in a template, an
 * alias of the file's own (generic too), and `(typeof LIST)[number]` over a `const` list. Every other kind of node
 * goes to the whole program, since it can reach past the file without naming anything there: an `import()` type, a
 * function another module adds overloads to, `keyof` a primitive whose global interface a module augments.
 */
const DECIDABLE = new Set([
    ts.SyntaxKind.TypeAliasDeclaration,
    ts.SyntaxKind.TypeParameter,
    ts.SyntaxKind.VariableDeclaration,
    ts.SyntaxKind.Identifier,
    ts.SyntaxKind.ExportKeyword,
    ts.SyntaxKind.DeclareKeyword,
    ts.SyntaxKind.LiteralType,
    ts.SyntaxKind.StringLiteral,
    ts.SyntaxKind.NumericLiteral,
    ts.SyntaxKind.NoSubstitutionTemplateLiteral,
    ts.SyntaxKind.UnionType,
    ts.SyntaxKind.ParenthesizedType,
    ts.SyntaxKind.TypeReference,
    ts.SyntaxKind.TypeQuery,
    ts.SyntaxKind.IndexedAccessType,
    ts.SyntaxKind.TemplateLiteralType,
    ts.SyntaxKind.TemplateLiteralTypeSpan,
    ts.SyntaxKind.TemplateHead,
    ts.SyntaxKind.TemplateMiddle,
    ts.SyntaxKind.TemplateTail,
    ts.SyntaxKind.StringKeyword,
    ts.SyntaxKind.NumberKeyword,
    ts.SyntaxKind.NeverKeyword,
    ts.SyntaxKind.ArrayLiteralExpression,
    ts.SyntaxKind.AsExpression,
])

/**
 * Whether `symbol`'s type is decided in `file` alone: its declarations, and those of every name they use (and every
 * name theirs use, in turn), are in `file` and nowhere else, outside any `declare global` or `declare module`, and
 * written only in the syntax of {@link DECIDABLE}. Then `file` read with no import resolved gives the type the app's
 * whole program gives. Anything else is read from the whole program, which costs time, never an answer.
 */
function decidedInFile(checker: ts.TypeChecker, symbol: ts.Symbol, file: ts.SourceFile): boolean {
    const seen = new Set<ts.Symbol>()
    const pending = [symbol]
    while (pending.length > 0) {
        const current = pending.pop()!
        if (seen.has(current)) continue
        seen.add(current)
        if (current.flags & ts.SymbolFlags.Alias) return false
        const declarations = current.declarations ?? []
        if (declarations.length === 0) return false
        for (const declaration of declarations) {
            if (declaration.getSourceFile() !== file) return false
            if (ts.findAncestor(declaration.parent, ts.isModuleDeclaration)) return false
            let decided = true
            const visit = (node: ts.Node): void => {
                if (!decided) return
                if (!DECIDABLE.has(node.kind)) decided = false
                // A list's members, `(typeof LIST)[number]`: no index on a primitive's apparent type.
                else if (ts.isIndexedAccessTypeNode(node)) {
                    let object = node.objectType
                    while (ts.isParenthesizedTypeNode(object)) object = object.type
                    decided =
                        node.indexType.kind === ts.SyntaxKind.NumberKeyword &&
                        ts.isTypeQueryNode(object) &&
                        ts.isIdentifier(object.exprName) &&
                        declaresList(checker.getSymbolAtLocation(object.exprName))
                } else if (ts.isTypeQueryNode(node)) decided = ts.isIdentifier(node.exprName)
                // The `const` of `as const` is the assertion, not a name the file declares.
                else if (ts.isIdentifier(node) && !ts.isConstTypeReference(node.parent)) {
                    const used = checker.getSymbolAtLocation(node)
                    if (used === undefined) decided = false
                    else pending.push(used)
                }
                ts.forEachChild(node, visit)
            }
            visit(declaration)
            if (!decided) return false
        }
    }
    return true
}

/** Whether `symbol` is a variable whose value is an array literal (`['a.b', 'c'] as const`): a list, not a primitive. */
function declaresList(symbol: ts.Symbol | undefined): boolean {
    const declaration = symbol?.valueDeclaration
    if (!declaration || !ts.isVariableDeclaration(declaration) || !declaration.initializer) return false
    let value: ts.Expression = declaration.initializer
    while (ts.isAsExpression(value)) value = value.expression
    return ts.isArrayLiteralExpression(value)
}

/** The verbs of `symbol`, the seam's `AppAuditAction`, and what kept any from being read. */
function verbsOf(checker: ts.TypeChecker, exported: ts.Symbol, shown: string): { verbs: string[]; problems: string[] } {
    const symbol = exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported
    const type = checker.getDeclaredTypeOfSymbol(symbol)
    if (type.flags & ts.TypeFlags.Never) return { verbs: [], problems: [] }
    const members = type.isUnion() ? type.types : [type]
    const verbs: string[] = []
    const problems: string[] = []
    for (const member of members) {
        if (member.isStringLiteral()) verbs.push(member.value)
        else if (member.flags & ts.TypeFlags.Any) {
            // What TypeScript makes of a name it could not resolve (an import it could not follow).
            problems.push(
                `${shown}'s AppAuditAction could not be resolved: an import of the seam's did not resolve under its ` +
                    'tsconfig, so its verbs cannot be listed',
            )
        } else {
            problems.push(
                `${shown}'s AppAuditAction holds ${checker.typeToString(member)}, not one verb: declare it as a union ` +
                    "of string literals, so the app's verbs can be listed and labelled",
            )
        }
    }
    return { verbs: verbs.sort(), problems }
}

/**
 * The tsconfig that holds `file`: the nearest above it, or, when that one is a solution (`files: []` and
 * `references`), the referenced project that includes the file. Undefined when there is none.
 */
function projectOf(file: string): ts.ParsedCommandLine | undefined {
    const host = { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} }
    const parse = (config: string) => ts.getParsedCommandLineOfConfigFile(config, {}, host)
    const nearest = ts.findConfigFile(path.dirname(file), ts.sys.fileExists)
    const parsed = nearest ? parse(nearest) : undefined
    if (!parsed || parsed.fileNames.includes(file)) return parsed
    for (const reference of parsed.projectReferences ?? []) {
        const referenced = parse(ts.resolveProjectReferencePath(reference))
        if (referenced?.fileNames.includes(file)) return referenced
    }
    return parsed
}

/**
 * The app's verbs whose label is missing, or not plain text, in one of `catalogs` (locale to merged catalog). A label
 * is read as next-intl reads `auditActions.<verb>`, each dot a level of nesting, so a key holding the whole dotted
 * verb is named for what it is: one that never resolves.
 */
export function auditVerbLabelProblems(
    verbs: readonly string[],
    catalogs: Readonly<Record<string, MessageTree>>,
): string[] {
    const problems: string[] = []
    for (const verb of verbs) {
        // One of SSSB's own verbs is labelled by SSSB (`auditTrail.actions.<verb>`), and the list reads it there.
        if (isFrameworkAuditAction(verb)) continue
        if (!isAuditVerb(verb)) {
            problems.push(`${verb} is not an audit verb (letters, digits and hyphens, in segments joined by dots)`)
            continue
        }
        const segments = verb.split('.')
        const nested = segments.reduceRight<unknown>((inner, segment) => ({ [segment]: inner }), '…')
        const shape = JSON.stringify({ auditActions: nested })
        for (const [locale, catalog] of Object.entries(catalogs)) {
            let node: unknown = catalog['auditActions']
            for (const segment of segments) {
                node =
                    typeof node === 'object' && node !== null ? (node as Record<string, unknown>)[segment] : undefined
            }
            const namespace = catalog['auditActions']
            const flat = segments.length > 1 && typeof namespace === 'object' && namespace !== null && verb in namespace
            if (typeof node !== 'string' || node.trim() === '') {
                problems.push(
                    `${locale}: auditActions.${verb} is missing; next-intl reads each dot as a level, so label it as ` +
                        `${shape}` +
                        (flat ? `, not as one key "${verb}", which never resolves` : ''),
                )
            } else if (NOT_PLAIN.test(node)) problems.push(`${locale}: auditActions.${verb} is not plain text`)
        }
    }
    return problems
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
 * fixed org source, with the role that source gives). `subjectFor` is the list's judgement of the app's seams
 * (`auditListSubjectFor`'s), which refuses an app subject that names one of SSSB's, or is exported from both seams.
 */
export async function outsiderAdmissions(
    subjectFor: (user: AuthUser) => AbilitySubject | Promise<AbilitySubject>,
    roles: readonly OutsiderRole[] = OUTSIDER_ROLES,
    homes: readonly { orgSlug: string; role: OutsiderRole }[] = [],
): Promise<string[]> {
    const admitted: string[] = []
    const placed = [...roles.map((role) => ({ role, orgSlug: NOBODYS_ORG })), ...homes]
    for (const { role, orgSlug } of placed) {
        const user = outsider(role, orgSlug)
        let subject: AbilitySubject
        try {
            subject = await subjectFor(user)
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
