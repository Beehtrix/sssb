import { RuleTester } from 'eslint'
import { describe, expect, it } from 'vitest'
import typescriptEslint from 'typescript-eslint'
import sssb from '@sssb/eslint-plugin'
import { APP, lint } from './lint-text'

/**
 * Pins what `sssb/await-audit-list-check` (@sssb/eslint-plugin) matches and leaves alone (safeinsights/sssb#1012):
 * a call to `canReadAuditList` from `@sssb/kit/server-lib/audit-list` that is not consumed as a promise. TypeScript
 * flags a promise tested bare and nothing else (TS2801), so `!canReadAuditList(user)`, the form the issue found, is
 * what the first block of invalid cases holds.
 */
RuleTester.describe = describe
RuleTester.it = it

const IMPORT = "import { canReadAuditList } from '@sssb/kit/server-lib/audit-list'\n"
const ruleTester = new RuleTester({ languageOptions: { ecmaVersion: 'latest', sourceType: 'module' } })
const typed = new RuleTester({
    languageOptions: { ecmaVersion: 'latest', sourceType: 'module', parser: typescriptEslint.parser },
})
const rule = sssb.rules['await-audit-list-check']!
const unawaited = (name = 'canReadAuditList') => [{ messageId: 'unawaited', data: { name } }]

ruleTester.run('sssb/await-audit-list-check', rule, {
    valid: [
        // awaited, in each place a page awaits it
        { code: `${IMPORT}async function f(user) { if (!(await canReadAuditList(user))) return 1 }` },
        { code: `${IMPORT}async function f(user) { const ok = await canReadAuditList(user); return ok }` },
        { code: `${IMPORT}async function f(user) { return { href: (await canReadAuditList(user)) ? 'a' : null } }` },
        // handed on as a promise; what the caller does with it is outside the rule's reach, a callback's return
        // (`users.filter((user) => canReadAuditList(user))`) included
        { code: `${IMPORT}async function f(user) { return canReadAuditList(user) }` },
        { code: `${IMPORT}const g = (user) => canReadAuditList(user)` },
        { code: `${IMPORT}export const g = (users) => users.filter((user) => canReadAuditList(user))` },
        { code: `${IMPORT}const g = (user) => canReadAuditList(user).then((ok) => ok)` },
        { code: `${IMPORT}const g = (user) => canReadAuditList(user).catch(() => false)` },
        { code: `${IMPORT}const g = (user) => Promise.all([canReadAuditList(user), 1])` },
        { code: `${IMPORT}const g = (user) => Promise.allSettled([1, canReadAuditList(user)])` },
        // handed on through a conditional, a logical operator's right side, a sequence's last expression, an optional call
        { code: `${IMPORT}async function f(a, u) { return a ? canReadAuditList(u) : false }` },
        { code: `${IMPORT}async function f(a, u) { return !(await (a && canReadAuditList(u))) }` },
        { code: `${IMPORT}async function f(a, u) { return await (a ? canReadAuditList(u) : false) }` },
        { code: `${IMPORT}async function f(u) { return await (log(), canReadAuditList(u)) }` },
        { code: `${IMPORT}async function f(u) { return !(await canReadAuditList?.(u)) }` },
        { code: `${IMPORT}async function f(u) { return (await Promise.all([canReadAuditList(u), 1]))[0] }` },
        { code: `${IMPORT}async function f(u) { return await canReadAuditList(u).catch(() => false) }` },
        // started early in a const, and every read of it consumed as a promise later (safeinsights/sssb#1038's review)
        {
            code: `${IMPORT}async function f(u) { const p = canReadAuditList(u); const o = await g(); return (await p) && o }`,
        },
        { code: `${IMPORT}async function f(u) { const p = canReadAuditList(u); await Promise.all([p, g()]) }` },
        { code: `${IMPORT}async function f(u) { const p = canReadAuditList(u); const q = p; return await q }` },
        { code: `${IMPORT}async function f(u) { const p = canReadAuditList(u); return p.then((ok) => ok) }` },
        // React's `use`, which a sync server component reads a promise with
        {
            code: `import { use } from 'react'\n${IMPORT}export function Page({ u }) { return use(canReadAuditList(u)) ? 1 : 2 }`,
        },
        {
            code: `import * as React from 'react'\n${IMPORT}export function Page({ u }) { return React.use(canReadAuditList(u)) }`,
        },
        {
            code: `import React from 'react'\n${IMPORT}export function Page({ u }) { const ok = React.use(canReadAuditList(u)); return ok }`,
        },
        // under another local name, and through a namespace
        {
            code: "import { canReadAuditList as can } from '@sssb/kit/server-lib/audit-list'\nasync function f(u) { return await can(u) }",
        },
        {
            code: "import * as audit from '@sssb/kit/server-lib/audit-list'\nasync function f(u) { return await audit.canReadAuditList(u) }",
        },
        // not the helper: a local of the same name, another module's, another export of the module
        { code: 'const canReadAuditList = () => true\nif (!canReadAuditList(1)) throw new Error()' },
        { code: "import { canReadAuditList } from './mine'\nif (!canReadAuditList(1)) throw new Error()" },
        {
            code: "import { auditListSubjectFor } from '@sssb/kit/server-lib/audit-list'\nconst p = auditListSubjectFor(1)",
        },
        { code: "import * as audit from '@sssb/kit/server-lib/audit-list'\nconst p = audit.loadAuditPage(1)" },
        { code: "import * as mine from './mine'\nif (!mine.canReadAuditList(1)) throw new Error()" },
        // a shadowing parameter is a local, not the import
        { code: `${IMPORT}const g = (canReadAuditList) => !canReadAuditList(1)` },
        // never imported: the rule follows the import and nothing else
        { code: 'export const g = (user) => !canReadAuditList(user)' },
    ],
    invalid: [
        // the issue's own form, the one TypeScript does not flag
        { code: `${IMPORT}export const g = (user) => !canReadAuditList(user)`, errors: unawaited() },
        { code: `${IMPORT}async function f(user) { if (!canReadAuditList(user)) return 1 }`, errors: unawaited() },
        // the bare forms TypeScript does flag are reported here too, so one gate says it
        { code: `${IMPORT}async function f(user) { if (canReadAuditList(user)) return 1 }`, errors: unawaited() },
        { code: `${IMPORT}export const g = (user) => (canReadAuditList(user) ? '/a' : null)`, errors: unawaited() },
        { code: `${IMPORT}export const g = (user) => canReadAuditList(user) && '/a'`, errors: unawaited() },
        // stored and tested later, an argument, discarded, in a template
        {
            code: `${IMPORT}async function f(user) { const ok = canReadAuditList(user); return ok ? 1 : 2 }`,
            errors: unawaited(),
        },
        { code: `${IMPORT}export const g = (user) => redirectIf(canReadAuditList(user))`, errors: unawaited() },
        { code: `${IMPORT}export function f(user) { canReadAuditList(user) }`, errors: unawaited() },
        { code: `${IMPORT}export const g = (user) => \`\${canReadAuditList(user)}\``, errors: unawaited() },
        // a const read once as a promise and once as a value, or never read; a `let`, which can be changed
        {
            code: `${IMPORT}async function f(u) { const p = canReadAuditList(u); await p; return p ? 1 : 2 }`,
            errors: unawaited(),
        },
        { code: `${IMPORT}async function f(u) { const p = canReadAuditList(u) }`, errors: unawaited() },
        { code: `${IMPORT}async function f(u) { let p = canReadAuditList(u); return await p }`, errors: unawaited() },
        // a const read in its own initializer (a TDZ error when it runs) is judged, not followed for ever
        {
            code: `${IMPORT}async function f(a, u) { const p = a ? canReadAuditList(u) : p; return p ? 1 : 2 }`,
            errors: unawaited(),
        },
        {
            code: `${IMPORT}async function f(a, u) { const p = a ? canReadAuditList(u) : p; return await p }`,
            errors: unawaited(),
        },
        // a `use` that is not React's
        {
            code: `${IMPORT}const use = (x) => x\nexport const g = (u) => !use(canReadAuditList(u))`,
            errors: unawaited(),
        },
        {
            code: `import { use } from './mine'\n${IMPORT}export const g = (u) => use(canReadAuditList(u))`,
            errors: unawaited(),
        },
        // an array that is not a Promise combinator's argument
        { code: `${IMPORT}export const g = (user) => [canReadAuditList(user)].every(Boolean)`, errors: unawaited() },
        { code: `${IMPORT}export const g = (user) => other.all([canReadAuditList(user)])`, errors: unawaited() },
        // a chain or a combinator makes another promise, which is as truthy as this one
        { code: `${IMPORT}export const g = (u) => !canReadAuditList(u).catch(() => false)`, errors: unawaited() },
        { code: `${IMPORT}export const g = (u) => !Promise.all([canReadAuditList(u)])`, errors: unawaited() },
        { code: `${IMPORT}export const g = (u) => (a ? canReadAuditList(u) : false) && 1`, errors: unawaited() },
        { code: `${IMPORT}export const g = (u) => !(a && canReadAuditList(u))`, errors: unawaited() },
        { code: `${IMPORT}export const g = (u) => !canReadAuditList?.(u)`, errors: unawaited() },
        // a .then that is not called is no consumption
        { code: `${IMPORT}export const g = (user) => !canReadAuditList(user).then`, errors: unawaited() },
        // under another local name, and through a namespace
        {
            code: "import { canReadAuditList as can } from '@sssb/kit/server-lib/audit-list'\nexport const g = (u) => !can(u)",
            errors: unawaited(),
        },
        {
            code: "import * as audit from '@sssb/kit/server-lib/audit-list'\nexport const g = (u) => !audit.canReadAuditList(u)",
            errors: unawaited(),
        },
        // each un-awaited call is its own finding
        {
            code: `${IMPORT}export const g = (user) => !canReadAuditList(user) || !canReadAuditList(user)`,
            errors: [...unawaited(), ...unawaited()],
        },
    ],
})

typed.run('sssb/await-audit-list-check (TypeScript)', rule, {
    valid: [
        {
            code: `${IMPORT}export async function f(user: U) { return (await canReadAuditList(user as U)) ? 1 : 2 }\ntype U = never`,
        },
        { code: `${IMPORT}export const g = (user: U) => canReadAuditList(user)!.then((ok) => ok)\ntype U = never` },
    ],
    invalid: [
        {
            code: `${IMPORT}export const g = (user: U) => !canReadAuditList(user as U)\ntype U = never`,
            errors: unawaited(),
        },
        {
            code: `${IMPORT}export const g = (user: U) => !(canReadAuditList(user) as unknown as boolean)\ntype U = never`,
            errors: unawaited(),
        },
    ],
})

describe('the app preset', () => {
    it('enables it in src/ and config/, whatever the file', async () => {
        const code = `${IMPORT}export const hidden = (user: never) => !canReadAuditList(user)\n`
        for (const path of [`${APP}/src/app/page.tsx`, `${APP}/src/domain/audit.ts`, `${APP}/config/hide.ts`]) {
            const found = await lint(path, code)
            expect(
                found.filter((finding) => finding.rule === 'sssb/await-audit-list-check'),
                path,
            ).toHaveLength(1)
        }
    })

    it('leaves a test file to await it as it likes', async () => {
        const code = `${IMPORT}export const hidden = (u: never) => expect(canReadAuditList(u)).resolves.toBe(true)\n`
        expect(await lint(`${APP}/src/domain/audit.test.ts`, code)).toEqual([])
    })

    it('says where to read about it, in the guide the workspace carries', async () => {
        const [finding] = (
            await lint(
                `${APP}/src/domain/audit.ts`,
                `${IMPORT}export const hidden = (u: never) => !canReadAuditList(u)\n`,
            )
        ).filter((each) => each.rule === 'sssb/await-audit-list-check')
        expect(finding?.message).toMatch(/\(SSSB's guide, topic `teams-and-audit`\)\.$/)
    })
})
