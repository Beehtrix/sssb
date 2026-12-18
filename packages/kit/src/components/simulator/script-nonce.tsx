'use client'

import { createContext, useContext, useState, type ReactNode } from 'react'

/**
 * The request's Content-Security-Policy nonce inside the Simulator (safeinsights/sssb#453), which `SimulatorHost` takes
 * from the app's locale layout (`cspNonce()`, `@sssb/kit/server-lib/csp-nonce`). The mail viewer's frame is a `srcdoc`
 * document, which inherits the page's policy, so its link bridge runs only with the nonce. Undefined where the app
 * sends no such policy.
 */
const ScriptNonceContext = createContext<string | undefined>(undefined)

/**
 * Provides the nonce the page was LOADED with, never a later one: the policy that governs the document, and every frame
 * that inherits it, is the first response's. A `router.refresh()` renders the layout again for a new request, with a
 * new nonce, which no script of this document may carry.
 */
export function ScriptNonceProvider({ nonce, children }: { nonce: string | undefined; children: ReactNode }) {
    const [loaded] = useState(nonce)
    return <ScriptNonceContext.Provider value={loaded}>{children}</ScriptNonceContext.Provider>
}

export function useScriptNonce(): string | undefined {
    return useContext(ScriptNonceContext)
}
