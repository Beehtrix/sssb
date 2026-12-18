'use client'

import { createContext, useContext } from 'react'

/**
 * The request's Content-Security-Policy nonce inside the Simulator (safeinsights/sssb#453), which `SimulatorHost` takes
 * from the app's locale layout (`cspNonce()`, `@sssb/kit/server-lib/csp-nonce`). The mail viewer's frame is a `srcdoc`
 * document, which inherits the page's policy, so its link bridge runs only with the nonce. Undefined where the app
 * sends no such policy.
 */
export const ScriptNonceContext = createContext<string | undefined>(undefined)

export function useScriptNonce(): string | undefined {
    return useContext(ScriptNonceContext)
}
