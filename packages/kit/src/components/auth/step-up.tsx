'use client'

import { lazy, Suspense, useCallback, useMemo, useRef, type ReactNode } from 'react'
import { simulatedSecondFactorClient } from '../../adapters/fake/second-factor-client'
import type { SecondFactorClient } from '../../ports/second-factor'
import { useSecondFactorStepUp } from './second-factor-step-up'

/** The identity provider's half, loaded only in real mode: its client is handed back through the bridge. */
const RealClient = lazy(async () => ({
    default: (await import('../../adapters/real/security-form')).RealSecondFactorClientBridge,
}))

/**
 * A step-up before a sensitive action in a Next app, shipped in the kit so an app's glue calls it rather than carrying a
 * copy (safeinsights/sssb#114): `run(call)` makes the call and, where the server answers that a recent second factor is
 * needed (403 `second-factor-step-up`), asks for a code and makes the call once more. Render `dialog` once. In simulated
 * mode the code is checked by the Simulator's routes; in real mode by the identity provider's own client, loaded with
 * `import()` only then (`RealSecondFactorClientBridge`). A person with no authenticator app is sent to set one up at
 * `/<locale>/security`. Pass `simulated` from the server (`isSimulated`, `@sssb/kit/adapters/index`), which a client
 * component cannot read. A host with no Next server (the static demo) calls `useSecondFactorStepUp`
 * (`@sssb/kit/components/auth/second-factor-step-up`) with a client of its own.
 */
export function useStepUp({ simulated, locale }: { simulated: boolean; locale: string }): {
    run: (call: () => Promise<Response>) => Promise<Response>
    dialog: ReactNode
} {
    const real = useRef<SecondFactorClient | null>(null)
    const onClient = useCallback((client: SecondFactorClient | null) => {
        real.current = client
    }, [])
    const realSignOut = useRef<((redirectUrl: string) => Promise<boolean>) | null>(null)
    const onSignOut = useCallback((signOut: ((redirectUrl: string) => Promise<boolean>) | null) => {
        realSignOut.current = signOut
    }, [])
    // "Sign out and sign in again" (safeinsights/sssb#956): to the sign-in page, which returns the person here.
    const signInAgain = useCallback(async (): Promise<boolean> => {
        const here = `${window.location.pathname}${window.location.search}`
        const signIn = `/${locale}/signin?returnTo=${encodeURIComponent(here)}`
        // Real mode signs out through the provider's client, once its half has loaded; until then, and in simulated mode,
        // through the app's sign-out route, which revokes this session alone.
        if (!simulated && realSignOut.current) return realSignOut.current(signIn)
        const response = await fetch('/api/auth/signout', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
        })
        if (!response.ok) return false
        window.location.assign(signIn)
        return true
    }, [simulated, locale])
    const client = useMemo<Pick<SecondFactorClient, 'verify'>>(
        () =>
            simulated
                ? simulatedSecondFactorClient()
                : {
                      verify: async () => real.current?.verify() ?? { status: 'refused', reason: 'failed' },
                  },
        [simulated],
    )
    const { run, dialog } = useSecondFactorStepUp(client, { securityHref: `/${locale}/security`, signInAgain })
    return {
        run,
        dialog: (
            <>
                {dialog}
                {simulated ? null : (
                    <Suspense fallback={null}>
                        <RealClient onClient={onClient} onSignOut={onSignOut} />
                    </Suspense>
                )}
            </>
        ),
    }
}
