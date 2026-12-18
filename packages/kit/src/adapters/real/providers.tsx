'use client'

import { ClerkProvider } from '@clerk/nextjs'
import type { ReactNode } from 'react'

/**
 * Real-mode client providers. Only mounted when APP_MODE=real, so simulated mode ships zero Clerk
 * code. AUTHORED — CUTOVER (`auth-dev`).
 *
 * `nonce` is the request's Content-Security-Policy nonce (`cspNonce()`, `@sssb/kit/server-lib/csp-nonce`), for an app
 * whose policy allows scripts by nonce (SSSB's recipe `docs/recipes/csp.md`, safeinsights/sssb#453). Clerk's provider
 * takes it as a public prop and puts it on the script that loads Clerk's browser code and on its preload; without it a
 * nonce policy blocks both and sign-in cannot render. Left out when there is none.
 */
export function RealAuthProviders({ children, nonce }: { children: ReactNode; nonce?: string | undefined }) {
    return <ClerkProvider {...(nonce ? { nonce } : {})}>{children}</ClerkProvider>
}
