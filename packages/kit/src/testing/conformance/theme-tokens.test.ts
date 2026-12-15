import { describe, expect, it } from 'vitest'
import { expectTenantTokens, expectThemesAgree } from './theme-tokens'

// The check's loading of an app's `config/params.ts` runs in each app's own conformance suite, which holds one.
describe('the theme-tokens check', () => {
    it('passes an app that sets neither, or sets both to one theme', () => {
        expectThemesAgree(undefined, undefined)
        expectThemesAgree(undefined, {})
        expectThemesAgree({ radius: 'lg' }, { radius: 'lg' })
    })

    it('fails a parameter the app does not render, and an export the parameter does not declare', () => {
        expect(() => expectThemesAgree(undefined, { radius: 'lg' })).toThrow(/differ/)
        expect(() => expectThemesAgree({ radius: 'lg' }, {})).toThrow(/differ/)
        expect(() => expectThemesAgree({ radius: 'lg' }, { radius: 'xs' })).toThrow(/differ/)
    })

    it('fails tokens SSSB does not take', () => {
        expect(() => expectThemesAgree({ radius: 'round' }, { radius: 'round' })).toThrow(/radius must be one of/)
    })
})

describe("the theme-tokens check's seed tenants (safeinsights/sssb#466)", () => {
    it('passes a tenant that sets neither token, or tokens SSSB takes', () => {
        expectTenantTokens({ slug: 'plain' })
        expectTenantTokens({ slug: 'set', themePrimaryColor: 'teal', themeRadius: 'sm' })
    })

    it('fails an unknown colour or radius, naming the tenant and the token', () => {
        expect(() => expectTenantTokens({ slug: 'harbor', themePrimaryColor: 'chartreuse' })).toThrow(
            /Seed tenant harbor: its theme token primaryColor must be one of/,
        )
        expect(() => expectTenantTokens({ slug: 'lakeside', themeRadius: 'round' })).toThrow(
            /Seed tenant lakeside: its theme token radius must be one of/,
        )
    })
})
