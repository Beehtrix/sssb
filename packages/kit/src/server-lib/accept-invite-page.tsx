import { findOrg } from '@sssb/app-config/seed'
import { getTranslations } from 'next-intl/server'
import type { ReactNode } from 'react'
import { db, isSimulated } from '../adapters/index'
import { findInvite } from '../adapters/fake/auth'
import { AcceptInviteGlue } from '../components/auth/accept-invite-glue'
import { AcceptInviteShell, type AcceptInviteState } from '../components/auth/accept-invite-screen'
import { listOrgsForWorld } from '../db/org-lookup'

/** What the invitation link puts in the accept page's query: the fake's `invite`, or Clerk's ticket and status. */
export interface AcceptInviteSearch {
    invite?: string
    __clerk_ticket?: string
    __clerk_status?: string
}

/**
 * The accept-invitation page's body, for an app's `src/app/[locale]/accept-invite/page.tsx` to render with its locale
 * and query (the page the invitation link names: `sendOrgInvite` builds `/<locale>/accept-invite`). Public, outside
 * `(protected)`: whoever holds the link is accepting before any membership exists, which is what authorizes it.
 *
 * - **Simulated mode:** the invitation the link names, from the fake identity provider, with its team's name as the
 *   team's row now says it (a rename shows), and the form that posts to the app's simulated accept route
 *   (`/api/auth/accept-invite`, built on `@sssb/kit/server-lib/accept-invite`). An unknown or used invitation is shown as
 *   such.
 * - **Real mode:** the identity provider's own ticket sign-up (`@sssb/kit/adapters/real/accept-invite-form`), loaded
 *   with `import()`, which needs `RealAuthProviders` in the locale layout, as SSSB's sign-in does. It lands the person
 *   on `/<locale>/dashboard`.
 */
export async function AcceptInvitationPage({
    locale,
    search,
    legal,
}: {
    locale: string
    search: AcceptInviteSearch
    /** The app's terms, privacy notice and copyright, below the card in both modes (the guide's UI rule on `legal`). */
    legal?: ReactNode
}) {
    if (!isSimulated) {
        const [{ RealAcceptInviteForm }, t] = await Promise.all([
            import('../adapters/real/accept-invite-form'),
            getTranslations({ locale, namespace: 'acceptInvite' }),
        ])
        return (
            <AcceptInviteShell
                title={t('ticketTitle')}
                legal={legal}
                body={
                    <RealAcceptInviteForm
                        ticket={search.__clerk_ticket ?? null}
                        status={search.__clerk_status ?? null}
                        redirectTo={`/${locale}/dashboard`}
                        signInHref={`/${locale}/signin`}
                        labels={{
                            missingTicket: t('ticketMissing'),
                            accepting: t('ticketAccepting'),
                            oneMoment: t('ticketOneMoment'),
                            genericError: t('ticketError'),
                        }}
                    />
                }
            />
        )
    }

    const invite = search.invite ? findInvite(search.invite) : undefined
    // The team's row in the tenant the fake's `acceptInvite` joins the person to (the seed's), whose name a rename keeps
    // current: a slug is unique only within its tenant.
    const tenantSlug = invite ? findOrg(invite.orgSlug)?.tenantSlug : undefined
    const org =
        invite && tenantSlug
            ? (await listOrgsForWorld(db)).find((o) => o.slug === invite.orgSlug && o.tenantSlug === tenantSlug)
            : undefined
    const state: AcceptInviteState =
        invite && org
            ? { kind: 'valid', inviteId: invite.id, orgName: org.name, role: invite.role, email: invite.email }
            : { kind: 'invalid' }
    return <AcceptInviteGlue locale={locale} state={state} legal={legal} />
}
