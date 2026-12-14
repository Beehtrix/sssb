import { readFileSync } from 'node:fs'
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
     */
    test("reads nothing but the caller's own teams and the seed's tenants, which the authorization scan cannot see", () => {
        const file = path.join(__dirname, 'frame-glue-props.tsx')
        const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
        const imported: string[] = []
        const authUses: string[] = []
        const escapes: string[] = []
        // Globals and members that reach a module, the network or code by another road than an import.
        const ESCAPES = new Set([
            'require',
            'fetch',
            'process',
            'globalThis',
            'eval',
            'Function',
            'constructor',
            '__proto__',
        ])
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
            // Other ways to reach a module or the outside, which the scan refuses on a page: none belongs here.
            if (ts.isImportEqualsDeclaration(node)) imported.push(`(import =) ${node.getText(source)}`)
            if (ts.isExportDeclaration(node) && node.moduleSpecifier)
                imported.push(`(re-export) ${node.getText(source)}`)
            if (ts.isMetaProperty(node)) escapes.push(node.getText(source))
            if (ts.isIdentifier(node) && ESCAPES.has(node.text)) escapes.push(node.text)
            if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) {
                if (ESCAPES.has(node.argumentExpression.text)) escapes.push(node.argumentExpression.text)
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
