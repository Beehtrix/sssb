import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { makeTestTmpDir } from '../tmp-dir'
import { realAuthProvider, realAuthProviderGaps } from './auth-provider'

/** The `real-auth-provider` check on scratch apps: each case writes a small `src/app` tree. */

const SIGN_IN_PAGE = `
export default async function Page() {
    const { RealSignInForm } = await import('@sssb/kit/adapters/real/sign-in-form')
    return <RealSignInForm />
}
`
const PROVIDER_LAYOUT = `
async function AuthProviders({ children }) {
    const { RealAuthProviders } = await import('@sssb/kit/adapters/real/providers')
    return <RealAuthProviders>{children}</RealAuthProviders>
}
export default function Layout({ children }) { return <AuthProviders>{children}</AuthProviders> }
`
const PLAIN_LAYOUT = `export default function Layout({ children }) { return children }\n`

function app(files: Record<string, string>): string {
    const appDir = makeTestTmpDir('auth-provider-')
    for (const [rel, body] of Object.entries(files)) {
        const file = path.join(appDir, 'src/app', rel)
        mkdirSync(path.dirname(file), { recursive: true })
        writeFileSync(file, body)
    }
    return appDir
}

const check =
    realAuthProvider.tests[
        'every page that reaches a real auth form sits under a layout that reaches RealAuthProviders'
    ]!
const walked = realAuthProvider.tests["the app's src/app is really walked"]!

describe('real-auth-provider', () => {
    it('passes a sign-in page under a layout that loads the provider', () => {
        const appDir = app({
            'layout.tsx': PLAIN_LAYOUT,
            '[locale]/layout.tsx': PROVIDER_LAYOUT,
            '[locale]/signin/page.tsx': SIGN_IN_PAGE,
        })
        expect(realAuthProviderGaps(appDir).withForms).toEqual(['src/app/[locale]/signin/page.tsx'])
        expect(() => check({ appDir })).not.toThrow()
        expect(() => walked({ appDir })).not.toThrow()
    })

    it('fails a sign-in page with no provider above it, naming the page', () => {
        const appDir = app({ 'layout.tsx': PLAIN_LAYOUT, '[locale]/signin/page.tsx': SIGN_IN_PAGE })
        expect(() => check({ appDir })).toThrow(/src\/app\/\[locale\]\/signin\/page\.tsx/)
    })

    it('does not count a comment or a string naming the provider', () => {
        const appDir = app({
            'layout.tsx': `// import('@sssb/kit/adapters/real/providers')\nconst s = '@sssb/kit/adapters/real/providers'\n${PLAIN_LAYOUT}`,
            'signin/page.tsx': SIGN_IN_PAGE,
        })
        expect(realAuthProviderGaps(appDir).gaps).toEqual(['src/app/signin/page.tsx'])
    })

    it("does not count a sibling directory's layout, only the page's own and those above it", () => {
        const appDir = app({
            'layout.tsx': PLAIN_LAYOUT,
            'other/layout.tsx': PROVIDER_LAYOUT,
            'signin/page.tsx': SIGN_IN_PAGE,
        })
        expect(realAuthProviderGaps(appDir).gaps).toEqual(['src/app/signin/page.tsx'])
    })

    it('sees the invite form and a static import too', () => {
        const appDir = app({
            'layout.tsx': PLAIN_LAYOUT,
            'invite/page.tsx': `import { RealAcceptInviteForm } from '@sssb/kit/adapters/real/accept-invite-form'\nexport default RealAcceptInviteForm\n`,
        })
        expect(realAuthProviderGaps(appDir).gaps).toEqual(['src/app/invite/page.tsx'])
    })

    it("sees SSSB's accept page, which loads the invite form in real mode", () => {
        const appDir = app({
            'layout.tsx': PLAIN_LAYOUT,
            'accept/page.tsx': `import { AcceptInvitationPage } from '@sssb/kit/server-lib/accept-invite-page'\nexport default AcceptInvitationPage\n`,
        })
        expect(realAuthProviderGaps(appDir).gaps).toEqual(['src/app/accept/page.tsx'])
    })

    it("sees SSSB's step-up hook, which loads the security form's client bridge in real mode, through a page's glue", () => {
        const appDir = app({
            'layout.tsx': PLAIN_LAYOUT,
            'team/glue.tsx': `'use client'\nimport { useStepUp } from '@sssb/kit/components/auth/step-up'\nexport function Glue() { useStepUp({ simulated: false, locale: 'en' }); return null }\n`,
            'team/page.tsx': `import { Glue } from './glue'\nexport default function Page() { return <Glue /> }\n`,
        })
        expect(realAuthProviderGaps(appDir).gaps).toEqual(['src/app/team/page.tsx'])
    })

    it('sees the refused-account form', () => {
        const appDir = app({
            'layout.tsx': PLAIN_LAYOUT,
            'refused/page.tsx': `const { RealAccountRefused } = await import('@sssb/kit/adapters/real/account-refused-form')\nexport default RealAccountRefused\n`,
        })
        expect(realAuthProviderGaps(appDir).gaps).toEqual(['src/app/refused/page.tsx'])
    })

    it("sees the header's real user menu, loaded by a layout", () => {
        const appDir = app({
            'layout.tsx': PLAIN_LAYOUT,
            '(protected)/layout.tsx': `const { RealUserMenu } = await import('@sssb/kit/adapters/real/user-menu')\nexport default RealUserMenu\n`,
        })
        expect(realAuthProviderGaps(appDir).gaps).toEqual(['src/app/(protected)/layout.tsx'])
    })

    it('sees a form loaded with require() or import = require(), and a provider loaded either way', () => {
        const appDir = app({
            'layout.tsx': PLAIN_LAYOUT,
            'a/page.tsx': `const { RealSignInForm } = require('@sssb/kit/adapters/real/sign-in-form')\nexport default RealSignInForm\n`,
            'b/page.tsx': `import form = require('@sssb/kit/adapters/real/accept-invite-form')\nexport default form.RealAcceptInviteForm\n`,
            'c/layout.tsx': `const { RealAuthProviders } = require('@sssb/kit/adapters/real/providers')\nexport default RealAuthProviders\n`,
            'c/page.tsx': `const { RealSignInForm } = require('@sssb/kit/adapters/real/sign-in-form')\nexport default RealSignInForm\n`,
            'd/page.tsx': `import type form = require('@sssb/kit/adapters/real/sign-in-form')\nconst f = require(name)\nexport default f\n`,
        })
        expect(realAuthProviderGaps(appDir).gaps).toEqual(['src/app/a/page.tsx', 'src/app/b/page.tsx'])
    })

    it("follows the app's own imports: a wrapper module, a re-exporting layout, a shared glue module", () => {
        const appDir = app({
            'layout.tsx': PLAIN_LAYOUT,
            '[locale]/layout.tsx': `export { default } from '@/components/locale-layout'\n`,
            '[locale]/signin/page.tsx': `import Glue from '../../_shared/sign-in-glue'\nexport default Glue\n`,
            '_shared/sign-in-glue.tsx': SIGN_IN_PAGE,
        })
        const components = path.join(appDir, 'src/components')
        mkdirSync(components, { recursive: true })
        writeFileSync(
            path.join(components, 'locale-layout.tsx'),
            `import { AuthProviders } from '@/adapters/real/auth-providers'\nexport default AuthProviders\n`,
        )
        mkdirSync(path.join(appDir, 'src/adapters/real'), { recursive: true })
        writeFileSync(path.join(appDir, 'src/adapters/real/auth-providers.tsx'), PROVIDER_LAYOUT)
        expect(realAuthProviderGaps(appDir)).toMatchObject({
            withForms: ['src/app/[locale]/signin/page.tsx'],
            gaps: [],
        })
    })

    it('does not count a type-only import, either way', () => {
        const appDir = app({
            'layout.tsx': `import type { RealAuthProviders } from '@sssb/kit/adapters/real/providers'\n${PLAIN_LAYOUT}`,
            'signin/page.tsx': SIGN_IN_PAGE,
            'about/page.tsx': `import type { RealSignInForm } from '@sssb/kit/adapters/real/sign-in-form'\nexport default () => null\n`,
        })
        expect(realAuthProviderGaps(appDir)).toMatchObject({
            withForms: ['src/app/signin/page.tsx'],
            gaps: ['src/app/signin/page.tsx'],
        })
    })

    it('does not count an import or export whose every name is a type', () => {
        const appDir = app({
            'layout.tsx': `import { type RealAuthProviders } from '@sssb/kit/adapters/real/providers'\n${PLAIN_LAYOUT}`,
            '(group)/layout.tsx': `export { type Glue } from '../provider-glue'\n${PLAIN_LAYOUT}`,
            'provider-glue.tsx': PROVIDER_LAYOUT,
            '(group)/signin/page.tsx': SIGN_IN_PAGE,
        })
        expect(realAuthProviderGaps(appDir).gaps).toEqual(['src/app/(group)/signin/page.tsx'])
    })

    it('resolves `.`, `.js` written for a `.tsx`, and the seam alias', () => {
        const appDir = app({
            'layout.tsx': `import Providers from './providers/index.js'\nexport default Providers\n`,
            'providers/index.tsx': `export { default } from './mount'\n`,
            'providers/mount.tsx': `import M from '@sssb/app-config/auth-mount'\nexport default M\n`,
            'signin/page.tsx': `import Glue from '.'\nexport default Glue\n`,
            'signin/index.tsx': SIGN_IN_PAGE,
        })
        mkdirSync(path.join(appDir, 'src/app-config'), { recursive: true })
        writeFileSync(path.join(appDir, 'src/app-config/auth-mount.tsx'), PROVIDER_LAYOUT)
        expect(realAuthProviderGaps(appDir)).toMatchObject({ withForms: ['src/app/signin/page.tsx'], gaps: [] })
    })

    it("does not let a layout's own template, or a global-error's layouts, cover them", () => {
        const appDir = app({
            'layout.tsx': `import F from '@sssb/kit/adapters/real/sign-in-form'\nexport default F\n`,
            'template.tsx': PROVIDER_LAYOUT,
            'global-error.tsx': SIGN_IN_PAGE,
            'signin/page.tsx': SIGN_IN_PAGE,
        })
        // The page sits inside the template, which mounts the provider; the layout and global-error do not.
        expect(realAuthProviderGaps(appDir).gaps).toEqual(['src/app/global-error.tsx', 'src/app/layout.tsx'])
    })

    it('settles a large app quickly: every module is parsed once, whatever the number of pages', () => {
        const files: Record<string, string> = { 'layout.tsx': PROVIDER_LAYOUT }
        const barrel = Array.from({ length: 600 }, (_, i) => `export * from '@/components/c${i}'`).join('\n')
        for (let i = 0; i < 300; i++) {
            files[`p${i}/page.tsx`] = `import * as C from '@/components'\nexport default () => C\n`
            files[`p${i}/loading.tsx`] = `import * as C from '@/components'\nexport default () => C\n`
        }
        const appDir = app(files)
        const components = path.join(appDir, 'src/components')
        mkdirSync(components, { recursive: true })
        writeFileSync(path.join(components, 'index.ts'), barrel)
        for (let i = 0; i < 600; i++) writeFileSync(path.join(components, `c${i}.tsx`), `export const C${i} = ${i}\n`)
        const started = performance.now()
        expect(realAuthProviderGaps(appDir).walked).toBe(601)
        expect(performance.now() - started).toBeLessThan(10_000)
    })

    it.skipIf(process.getuid?.() === 0)('reports a directory it cannot read, rather than throwing', () => {
        const appDir = app({ 'layout.tsx': PLAIN_LAYOUT, 'locked/page.tsx': SIGN_IN_PAGE })
        const locked = path.join(appDir, 'src/app/locked')
        chmodSync(locked, 0o000)
        try {
            expect(realAuthProviderGaps(appDir).unreadable).toEqual([
                expect.stringMatching(/^src\/app\/locked: .*EACCES/),
            ])
        } finally {
            chmodSync(locked, 0o755)
        }
    })

    // Root reads a file whatever its mode, so the case cannot be built there.
    it.skipIf(process.getuid?.() === 0)('reports a file it cannot read by its path, rather than throwing', () => {
        const appDir = app({
            'layout.tsx': PLAIN_LAYOUT,
            'page.tsx': `import Locked from './locked'\nexport default Locked\n`,
            'locked.tsx': 'export default () => null\n',
        })
        const locked = path.join(appDir, 'src/app/locked.tsx')
        chmodSync(locked, 0o000)
        try {
            expect(realAuthProviderGaps(appDir).unreadable).toEqual([
                expect.stringMatching(/^src\/app\/locked\.tsx: .*EACCES/),
            ])
            expect(() => walked({ appDir })).toThrow(/could not be read/)
        } finally {
            chmodSync(locked, 0o644)
        }
    })

    it('passes an app that loads no real auth form, and fails one with no src/app to walk', () => {
        expect(() => check({ appDir: app({ 'layout.tsx': PLAIN_LAYOUT, 'page.tsx': PLAIN_LAYOUT }) })).not.toThrow()
        expect(() => walked({ appDir: makeTestTmpDir('auth-provider-empty-') })).toThrow(/no page or layout found/)
    })
})
