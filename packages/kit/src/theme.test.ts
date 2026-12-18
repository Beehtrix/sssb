import { DEFAULT_THEME } from '@mantine/core'
import { findTenant, tenants } from '@sssb/app-config/seed'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { THEME_PRIMARY_COLOR_CHOICES, THEME_RADIUS_CHOICES } from './core/theme-tokens'
import { getTenantTheme } from './theme'

const deployment = vi.hoisted(() => ({ themeTokens: undefined as unknown, themeOverride: undefined as unknown }))

vi.mock('@sssb/app-config/identity', () => ({
    get themeTokens() {
        return deployment.themeTokens
    },
    get themeOverride() {
        return deployment.themeOverride
    },
}))

// A tenant whose seed record sets one token, or none, beside the fixture's two, which set both.
vi.mock('@sssb/app-config/seed', async (importOriginal) => {
    const seed = await importOriginal<typeof import('@sssb/app-config/seed')>()
    const all = [
        ...seed.tenants,
        { slug: 'colour-only', name: 'Colour Only', themePrimaryColor: 'pink' },
        { slug: 'plain', name: 'Plain' },
    ]
    return { ...seed, tenants: all, findTenant: (slug: string) => all.find((tenant) => tenant.slug === slug) }
})

/** The two tokens the theme was built from. */
function tokensOf(slug?: string) {
    const { primaryColor, defaultRadius } = getTenantTheme(slug)
    return [primaryColor, defaultRadius]
}

const first = () => [tenants[0]!.themePrimaryColor, tenants[0]!.themeRadius]

describe('getTenantTheme', () => {
    beforeEach(() => {
        deployment.themeTokens = undefined
        deployment.themeOverride = undefined
    })

    it("shows the hand over clickable controls in every tenant's theme, and an app's override sets it back", () => {
        for (const slug of [undefined, 'unseeded', ...tenants.map((tenant) => tenant.slug)]) {
            expect(getTenantTheme(slug).cursorType, String(slug)).toBe('pointer')
        }
        deployment.themeOverride = { cursorType: 'default' }
        expect(getTenantTheme().cursorType).toBe('default')
    })

    it("accepts exactly Mantine's colours and radius tokens", () => {
        expect([...THEME_PRIMARY_COLOR_CHOICES].sort()).toEqual(Object.keys(DEFAULT_THEME.colors).sort())
        expect([...THEME_RADIUS_CHOICES].sort()).toEqual(Object.keys(DEFAULT_THEME.radius).sort())
    })

    it('themes as before when the deployment sets nothing', () => {
        const second = findTenant(tenants[1]!.slug)!
        expect(tokensOf(second.slug)).toEqual([second.themePrimaryColor, second.themeRadius])
        // No tenant, and one the seed does not know: the first seeded tenant's.
        expect(tokensOf()).toEqual(first())
        expect(tokensOf('unseeded')).toEqual(first())
        deployment.themeTokens = {}
        expect(tokensOf('unseeded')).toEqual(first())
    })

    it("keeps a tenant's own tokens over the deployment's", () => {
        deployment.themeTokens = { primaryColor: 'cyan', radius: 'lg' }
        expect(tokensOf(tenants[0]!.slug)).toEqual(first())
    })

    it("gives a tenant with no value of its own the deployment's, token by token", () => {
        deployment.themeTokens = { primaryColor: 'cyan', radius: 'lg' }
        expect(tokensOf('plain')).toEqual(['cyan', 'lg'])
        expect(tokensOf('colour-only')).toEqual(['pink', 'lg'])
        expect(tokensOf('unseeded')).toEqual(['cyan', 'lg'])
        expect(tokensOf()).toEqual(['cyan', 'lg'])
    })

    it("falls back to SSSB's default for a seeded tenant, and the first tenant's for no tenant", () => {
        expect(tokensOf('plain')).toEqual(['indigo', 'md'])
        deployment.themeTokens = { radius: 'xs' }
        expect(tokensOf('colour-only')).toEqual(['pink', 'xs'])
        expect(tokensOf('plain')).toEqual(['indigo', 'xs'])
        expect(tokensOf()).toEqual([tenants[0]!.themePrimaryColor, 'xs'])
    })

    it('throws on deployment tokens that are not the shape', () => {
        deployment.themeTokens = { primaryColor: 'chartreuse' }
        expect(() => getTenantTheme()).toThrow(/primaryColor must be one of/)
    })
})
