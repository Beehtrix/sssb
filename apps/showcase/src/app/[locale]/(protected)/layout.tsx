import { setRequestLocale } from 'next-intl/server'
import { redirect } from 'next/navigation'
import type { ReactNode } from 'react'
import { analytics, auth, db } from '@sssb/kit/adapters/index'
import {
    agreementFacts,
    computePendingAgreements,
    gatesForAgreements,
    type PendingAgreement,
    pendingAgreementForGateId,
} from '@sssb/kit/core/agreements'
import { authorize } from '@sssb/kit/authz/authorize'
import { advisoryGates, evaluateGates, firstBlockingGate } from '@sssb/kit/core/gates'
import { listAgreementsForTenant, readAcceptancesForUser } from '@sssb/kit/db/agreements'
import { tenantIdForSlug } from '@sssb/kit/db/tenant-lookup'
import { AgreementAdvisoryBanner } from '@sssb/kit/components/agreements/agreement-advisory-banner'
import { DemoBanner } from '@sssb/kit/components/demo-banner'
import { AgreementGateGlue } from './agreement-gate-glue'
import { FrameGlue } from './frame-glue'
import { frameGlueProps } from './frame-glue-props'
import { PageViewTracker } from './page-view-tracker'

/** Everything in this group requires a signed-in user; signed-out visitors go to /signin. */
export default async function ProtectedLayout({
    children,
    params,
}: {
    children: ReactNode
    params: Promise<{ locale: string }>
}) {
    const { locale } = await params
    setRequestLocale(locale)

    const user = await auth.getCurrentUser()
    if (!user) redirect(`/${locale}${auth.signInPath()}`)
    // The gates below read the tenant's agreements and the caller's OWN acceptances of them: a self-only read, which
    // authorizes its self-only subject (a person without standing still reads their own, and still sees the gate).
    authorize(user, user.orgSlug, 'read', { type: 'AgreementAcceptance', ownerId: user.id })

    const demoBanner = await analytics.isFlagEnabled('demo-banner', false)

    // ── Access gates ────────────────────────────────────────────────────────────────────
    // The ONE hook point for the gate seam: assemble the actor's facts from this RSC's data reads,
    // evaluate the registered gates, and either render a blocking interstitial INSTEAD of children or
    // pass through with an advisory banner. The worked example is agreements; a future rider (email
    // verification, MFA, onboarding, entitlements) plugs into evaluateGates here with its own facts and
    // needs no change to this layout. The interstitial renders IN PLACE (no separate resolution route to
    // allowlist); the accept POST + reload re-runs this evaluation. signin/accept-invite live OUTSIDE
    // this layout, so they are never gated — no redirect loop is possible.
    let blockingAgreement: PendingAgreement | undefined
    let advisoryAgreements: PendingAgreement[] = []
    const tenantId = await tenantIdForSlug(db, user.tenantSlug)
    if (tenantId) {
        const [current, acceptances] = await Promise.all([
            listAgreementsForTenant(db, tenantId),
            readAcceptancesForUser(db, tenantId, user.id),
        ])
        const pending = computePendingAgreements(current, acceptances)
        const pendingGates = evaluateGates(gatesForAgreements(current), agreementFacts(pending))
        const blocker = firstBlockingGate(pendingGates)
        if (blocker) blockingAgreement = pendingAgreementForGateId(blocker.id, pending)
        advisoryAgreements = advisoryGates(pendingGates).flatMap((gate) => {
            const agreement = pendingAgreementForGateId(gate.id, pending)
            return agreement ? [agreement] : []
        })
    }

    // The app's page frame around the page, the same one the static demo renders (`src/components/app-frame.tsx`). What
    // it is given is built by the helper the `(account)` layout shares, for the security page of a signed-in person.
    return (
        <FrameGlue {...await frameGlueProps(user, locale)}>
            <PageViewTracker />
            {demoBanner && <DemoBanner />}
            {blockingAgreement ? (
                // A blocking gate replaces the app entirely with its resolution flow. The header stays so
                // sign-out / org-switch remain reachable while blocked.
                <AgreementGateGlue agreement={blockingAgreement} />
            ) : (
                <>
                    {advisoryAgreements.length > 0 && <AgreementAdvisoryBanner agreements={advisoryAgreements} />}
                    {children}
                </>
            )}
        </FrameGlue>
    )
}
