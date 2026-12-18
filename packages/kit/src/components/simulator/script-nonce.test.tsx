import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ScriptNonceProvider, useScriptNonce } from './script-nonce'

/**
 * The Simulator's nonce is the one the page was loaded with (safeinsights/sssb#453): a `router.refresh()` renders the
 * layout for a new request with a new nonce, which the document's policy, and the mail viewer's frame that inherits it,
 * do not name.
 */
let seen: Array<string | undefined> = []
function Reader() {
    seen.push(useScriptNonce())
    return null
}

beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    seen = []
})
afterEach(() => {
    document.body.innerHTML = ''
})

describe('ScriptNonceProvider', () => {
    it('keeps the first nonce it was given across a render with another', () => {
        const root = createRoot(document.body.appendChild(document.createElement('div')))
        act(() =>
            root.render(
                <ScriptNonceProvider nonce="Zmlyc3Q=">
                    <Reader />
                </ScriptNonceProvider>,
            ),
        )
        act(() =>
            root.render(
                <ScriptNonceProvider nonce="bGF0ZXI=">
                    <Reader />
                </ScriptNonceProvider>,
            ),
        )
        expect(seen).toEqual(['Zmlyc3Q=', 'Zmlyc3Q='])
        act(() => root.unmount())
    })

    it("takes the document's own nonce over a later request's, as after a soft navigation to another locale", () => {
        const loadedWith = document.createElement('script')
        loadedWith.setAttribute('nonce', 'ZG9jdW1lbnQ=')
        document.head.append(loadedWith)
        try {
            const root = createRoot(document.body.appendChild(document.createElement('div')))
            act(() =>
                root.render(
                    <ScriptNonceProvider nonce="bGF0ZXI=">
                        <Reader />
                    </ScriptNonceProvider>,
                ),
            )
            expect(seen).toEqual(['ZG9jdW1lbnQ='])
            act(() => root.unmount())
        } finally {
            loadedWith.remove()
        }
    })

    it('is undefined outside a provider', () => {
        const root = createRoot(document.body.appendChild(document.createElement('div')))
        act(() => root.render(<Reader />))
        expect(seen).toEqual([undefined])
        act(() => root.unmount())
    })
})
