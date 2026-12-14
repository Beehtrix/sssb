import path from 'node:path'
import ts from 'typescript'
import { describe, expect, test, vi } from 'vitest'
import { frameGlueProps } from './frame-glue-props'

/**
 * What the page frame is given for a person who is signed in, built on the server for both layouts that frame a page:
 * the person's own teams and tenant, and a user menu that signs out through the identity provider's client in real mode,
 * through the frame's own menu in simulated mode.
 */
const h = vi.hoisted(() => ({ simulated: true }))
vi.mock('@sssb/kit/adapters/index', () => ({
    auth: { listMyOrgs: async () => [{ slug: 'org-a', name: 'Org A' }] },
    get isSimulated() {
        return h.simulated
    },
}))
vi.mock('@sssb/kit/authz/authorize', () => ({ canInActiveOrg: () => true }))
vi.mock('@sssb/kit/adapters/real/user-menu', () => ({
    RealUserMenu: function RealUserMenu() {
        return null
    },
}))

const USER = { id: 'u1', name: 'Una One', email: 'una@example.test', tenantSlug: 'northwind', orgSlug: 'org-a' }

describe('frameGlueProps', () => {
    test("builds the frame's parts from the person, and leaves the menu to the frame in simulated mode", async () => {
        h.simulated = true
        const props = await frameGlueProps(USER as never, 'en')
        expect(props).toMatchObject({
            user: { name: 'Una One', email: 'una@example.test' },
            orgs: [{ slug: 'org-a', name: 'Org A' }],
            activeSlug: 'org-a',
            locale: 'en',
        })
        expect(props.tenantName).toBeTruthy()
        expect(props.userMenu).toBeNull()
        expect(props.operator).toBe(true)
    })

    test('gives the real user menu in real mode, with the links of this locale', async () => {
        h.simulated = false
        const { RealUserMenu } = await import('@sssb/kit/adapters/real/user-menu')
        const { userMenu } = await frameGlueProps(USER as never, 'es')
        const menu = userMenu as { type: unknown; props: Record<string, unknown> }
        expect(menu.type).toBe(RealUserMenu)
        expect(menu.props).toMatchObject({
            signedOutHref: '/es',
            profileHref: '/es/profile',
            securityHref: '/es/security',
        })
    })

    /**
     * The authorization scan does not read this file (the layouts only name `frameGlueProps`, which the app's
     * exemption admits), so this holds what it reads: every name it imports, each from its module, and every use of
     * `auth`, which must be a call of the one member it needs, the caller's own teams. A port reached any other way (a
     * further import from the adapters, `auth` held in a variable, destructured or indexed) fails it, as the scan fails
     * the same on a page. Change it on purpose, and authorize in the layouts that call it if it reads an org's data.
     * Like the scan, it holds the file against an edit that adds a read, not against code written to get past it.
     */
    test("reads nothing but the caller's own teams and the seed's tenants, which the authorization scan cannot see", () => {
        const file = path.join(__dirname, 'frame-glue-props.tsx')
        // A program of this one file, with no lib and nothing resolved: a name declared in the file (an import's binding
        // included) resolves to its declaration here, and a global resolves to nothing.
        const program = ts.createProgram([file], { noLib: true, noResolve: true, jsx: ts.JsxEmit.Preserve, types: [] })
        const checker = program.getTypeChecker()
        const source = program.getSourceFile(file)
        if (source === undefined) throw new Error(`cannot read ${file}`)
        const imported: string[] = []
        const authUses: string[] = []
        const escapes: string[] = []
        // The scan's rule for a page that reads nothing, held tighter: every name the file uses is declared in it, but
        // `undefined`. The scan also lets a page name inert globals (`INERT_GLOBALS` in SSSB's `authz/route-scan.ts`:
        // `Promise`, `URL`, `JSON`, …); this file needs none, so add one here on purpose if it ever does. Anything else
        // (`fetch`, `process`, `global`, `Reflect`, `require`, `module`, …) reaches a module, the network or another org's
        // rows by some other road than an import. Members and keys are named, never computed, so no key built at run time
        // reaches past what this test reads.
        const INERT = new Set(['undefined'])
        const declaredHere = (name: ts.Identifier): boolean => {
            const symbol = ts.isShorthandPropertyAssignment(name.parent)
                ? checker.getShorthandAssignmentValueSymbol(name.parent)
                : checker.getSymbolAtLocation(name)
            // An ambient declaration (`declare const fetch: any`, inside `declare global`) emits nothing: the name is the global.
            const ambient = (declaration: ts.Node): boolean => {
                for (let at: ts.Node | undefined = declaration; at !== undefined; at = at.parent) {
                    const modifiers = ts.canHaveModifiers(at) ? ts.getModifiers(at) : undefined
                    if (modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.DeclareKeyword)) return true
                }
                return false
            }
            return (
                symbol?.declarations?.some(
                    (declaration) => declaration.getSourceFile() === source && !ambient(declaration),
                ) === true
            )
        }
        /** A name that refers to a value: not a member's or a key's name, not a type, not an intrinsic JSX tag. */
        const isReference = (name: ts.Identifier): boolean => {
            const parent = name.parent
            if (ts.isPropertyAccessExpression(parent) && parent.name === name) return false
            if ((ts.isPropertyAssignment(parent) || ts.isPropertyDeclaration(parent)) && parent.name === name)
                return false
            if (ts.isJsxAttribute(parent) || (ts.isBindingElement(parent) && parent.propertyName === name)) return false
            if (
                ts.isJsxOpeningElement(parent) ||
                ts.isJsxSelfClosingElement(parent) ||
                ts.isJsxClosingElement(parent)
            ) {
                if (parent.tagName === name && /^[a-z]/.test(name.text)) return false
            }
            // A class's `extends` and an instantiation expression (`fetch<T>`) hold a value in a type node's shape.
            for (let at: ts.Node = name; at !== source; at = at.parent) {
                if (ts.isTypeNode(at) && !ts.isExpressionWithTypeArguments(at)) return false
            }
            return true
        }
        const visit = (node: ts.Node): void => {
            if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
                const from = node.moduleSpecifier.text
                const clause = node.importClause
                const typeOnly = clause?.isTypeOnly === true
                if (clause?.name) imported.push(`${from}: default ${clause.name.text}`)
                const bindings = clause?.namedBindings
                if (bindings && ts.isNamespaceImport(bindings)) imported.push(`${from}: * as ${bindings.name.text}`)
                if (bindings && ts.isNamedImports(bindings)) {
                    for (const element of bindings.elements) {
                        const name = element.propertyName ? `${element.propertyName.text} as ` : ''
                        const kind = typeOnly || element.isTypeOnly ? 'type ' : ''
                        imported.push(`${from}: ${kind}${name}${element.name.text}`)
                    }
                }
                if (!clause) imported.push(`${from}: (side effect)`)
                return
            }
            if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
                // `const { A, B } = await import('…')` names what it takes; anything else takes the whole module, and a
                // specifier that is not written out is a module nobody can pin.
                const argument = node.arguments[0]
                const from = argument !== undefined && ts.isStringLiteralLike(argument) ? argument.text : '(computed)'
                const awaited = ts.isAwaitExpression(node.parent) ? node.parent : undefined
                const declared = awaited && ts.isVariableDeclaration(awaited.parent) ? awaited.parent : undefined
                if (from !== '(computed)' && declared && ts.isObjectBindingPattern(declared.name)) {
                    for (const element of declared.name.elements) imported.push(`${from}: ${element.getText(source)}`)
                } else {
                    imported.push(`${from}: *`)
                }
            }
            // Other ways to reach a module or the outside: none belongs here.
            if (ts.isImportEqualsDeclaration(node)) imported.push(`(import =) ${node.getText(source)}`)
            if (ts.isExportDeclaration(node) && node.moduleSpecifier)
                imported.push(`(re-export) ${node.getText(source)}`)
            if (ts.isMetaProperty(node)) escapes.push(node.getText(source))
            if (ts.isIdentifier(node) && isReference(node) && !declaredHere(node) && !INERT.has(node.text)) {
                escapes.push(node.text)
            }
            if (ts.isElementAccessExpression(node) && !ts.isLiteralExpression(node.argumentExpression)) {
                escapes.push(`[${node.argumentExpression.getText(source)}]`)
            }
            if (ts.isComputedPropertyName(node) && !ts.isLiteralExpression(node.expression)) {
                escapes.push(`[${node.expression.getText(source)}]`)
            }
            // `Function` by way of any value's `constructor`, however it is reached: a member, a key, a destructure.
            if (
                (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) &&
                ['constructor', '__proto__'].includes(node.text)
            ) {
                escapes.push(node.text)
            }
            if (ts.isIdentifier(node) && node.text === 'auth') {
                const access = node.parent
                const called =
                    ts.isPropertyAccessExpression(access) &&
                    access.expression === node &&
                    ts.isCallExpression(access.parent) &&
                    access.parent.expression === access
                authUses.push(called ? `auth.${access.name.text}()` : `auth (${ts.SyntaxKind[access.kind]})`)
            }
            ts.forEachChild(node, visit)
        }
        visit(source)
        expect(imported.sort()).toEqual(
            [
                'react: type ComponentProps',
                'react: type ReactNode',
                '@sssb/kit/adapters/index: auth',
                '@sssb/kit/adapters/index: isSimulated',
                '@sssb/kit/authz/authorize: canInActiveOrg',
                '@sssb/kit/ports/auth: type AuthUser',
                '@app/seed: findTenant',
                './frame-glue: type FrameGlue',
                '@sssb/kit/adapters/real/user-menu: RealUserMenu',
            ].sort(),
        )
        expect(authUses).toEqual(['auth.listMyOrgs()'])
        expect(escapes).toEqual([])
    })
})
