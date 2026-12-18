import { existsSync } from 'node:fs'
import path from 'node:path'
import { render } from '@react-email/render'
import { createElement } from 'react'
import { expect } from 'vitest'
import { parseThemeTokens } from '../../core/theme-tokens'
import { tenants } from '@sssb/app-config/seed'
import { buildInviteEmailHtml, buildNotificationEmailHtml } from '../../demo-static/email-html'
import { emailBrandFor } from '../../email/brand'
import { InviteEmail } from '../../email/templates/invite-email'
import { NotificationEmail } from '../../email/templates/notification-email'
import { seamThemeTokens } from '../../seam-theme-tokens'
import { getTenantTheme } from '../../theme'
import type { CheckImpl } from './types'

/**
 * `theme-tokens`: the theme the app renders is the one its deployment declares. `getTenantTheme` reads the identity
 * seam's optional `themeTokens`, while `SssbApp` checks `params.ui.theme` (`config/params.ts`): an app that set only
 * the parameter would deploy and show nothing of it, and one that set only the export would skip synth's check. An app
 * that sets neither passes. And the emails SSSB sends for it (an invitation, a notification, and the static demo's
 * twins of both) draw their button in that theme, as a signed-out page renders it (safeinsights/sssb#119).
 */
export const themeTokens: CheckImpl = {
    tests: {
        "params.ui.theme and the identity seam's themeTokens agree": async ({ appDir }) => {
            const file = path.join(appDir, 'config/params.ts')
            const loaded = existsSync(file) ? ((await import(/* @vite-ignore */ file)) as ParamsModule) : {}
            expectThemesAgree(seamThemeTokens(), loaded.params?.ui?.theme)
        },
        "every seed tenant's theme tokens are ones SSSB takes": () => {
            for (const tenant of tenants) expectTenantTokens(tenant)
        },
        "SSSB's emails draw their button in the deployment's theme": async () => {
            await expectEmailsThemed(getTenantTheme())
        },
    },
}

/**
 * Fails unless every email SSSB draws a button in carries `theme`'s fill, text colour and radius on it: the server's
 * invitation and notification templates, and the static demo's twins of them.
 */
export async function expectEmailsThemed(theme: Parameters<typeof emailBrandFor>[0]): Promise<void> {
    const brand = emailBrandFor(theme)
    const action = { href: 'https://app.example/profile', label: 'Open' }
    const emails = {
        'the invitation email': await render(
            createElement(InviteEmail, {
                labels: { preview: 'P', heading: 'H', body: 'B', button: 'Accept', linkFallback: 'Or open' },
                acceptUrl: action.href,
            }),
        ),
        'the notification email': await render(
            createElement(NotificationEmail, {
                labels: { preview: 'P', heading: 'H', body: 'B', footer: 'F' },
                action,
            }),
        ),
        "the static demo's invitation email": buildInviteEmailHtml(
            { heading: 'H', body: 'B', button: 'Accept', linkFallback: 'Or open' },
            action.href,
        ),
        "the static demo's notification email": buildNotificationEmailHtml(
            { title: 'T', body: 'B', footer: 'F' },
            action,
        ),
    }
    // Spaces taken out of both sides, so a colour an app's palette writes with them (`rgb(1, 2, 3)`) compares as one.
    const compact = (css: string) => css.replace(/\s+/g, '')
    for (const [name, html] of Object.entries(emails)) {
        const style = compact(/<a [^>]*style="([^"]*)"/.exec(html)?.[1] ?? '')
        expect(style, `${name}'s button is not drawn in the deployment's theme`).toContain(
            compact(`background-color:${brand.fill};color:${brand.text}`),
        )
        expect(style, `${name}'s button does not take the deployment's radius`).toContain(
            compact(`border-radius:${brand.radius}`),
        )
    }
}

interface ParamsModule {
    params?: { ui?: { theme?: unknown } }
}

/** Fails unless the seam's `themeTokens` and `params.ui.theme` set the same tokens, each one SSSB takes. */
export function expectThemesAgree(rendered: unknown, declared: unknown): void {
    expect(
        parseThemeTokens(rendered),
        "config/params.ts's params.ui.theme and the themeTokens export of src/app-config/identity.ts differ: the app " +
            'renders the export, so make it the parameter',
    ).toEqual(parseThemeTokens(declared))
}

/**
 * Fails unless a seed tenant's `themePrimaryColor` and `themeRadius`, where set, are tokens SSSB takes, naming the
 * tenant: `getTenantTheme` hands them to Mantine as they are, and an unknown colour throws on every page of the tenant
 * (safeinsights/sssb#466).
 */
export function expectTenantTokens(tenant: { slug: string; themePrimaryColor?: string; themeRadius?: string }): void {
    const tokens = {
        ...(tenant.themePrimaryColor === undefined ? {} : { primaryColor: tenant.themePrimaryColor }),
        ...(tenant.themeRadius === undefined ? {} : { radius: tenant.themeRadius }),
    }
    try {
        parseThemeTokens(tokens)
    } catch (error) {
        throw new Error(`Seed tenant ${tenant.slug}: ${(error as Error).message.replace("The deployment's", 'its')}`, {
            cause: error,
        })
    }
}
