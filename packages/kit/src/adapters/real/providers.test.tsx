import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

/**
 * `RealAuthProviders` hands the request's Content-Security-Policy nonce to Clerk's provider, through its public `nonce`
 * prop (safeinsights/sssb#453), which puts it on the script that loads Clerk's browser code and on its preload. Clerk's
 * provider is replaced by one that records its props; never run against a real Clerk instance (cutover row `auth-dev`).
 */
const h = vi.hoisted(() => ({ props: [] as Array<Record<string, unknown>> }))

vi.mock('@clerk/nextjs', () => ({
    ClerkProvider: ({ children, ...props }: { children: unknown } & Record<string, unknown>) => {
        h.props.push(props)
        return children
    },
}))

describe('RealAuthProviders', () => {
    it("passes the nonce to Clerk's provider, and nothing when there is none", async () => {
        const { RealAuthProviders } = await import('./providers')
        h.props = []
        const child = 'child'
        expect(renderToStaticMarkup(<RealAuthProviders nonce="YWJj">{child}</RealAuthProviders>)).toBe(child)
        renderToStaticMarkup(<RealAuthProviders nonce={undefined}>{child}</RealAuthProviders>)
        renderToStaticMarkup(<RealAuthProviders>{child}</RealAuthProviders>)
        expect(h.props).toEqual([{ nonce: 'YWJj' }, {}, {}])
    })
})
