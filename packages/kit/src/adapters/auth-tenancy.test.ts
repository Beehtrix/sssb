import { describe, expect, it } from 'vitest'
import { authRequiredEnv, authSettings, fixedOrgProblem } from './auth-tenancy'

const SINGLE = { AUTH_TENANCY: 'single', AUTH_TENANT_SLUG: 'harbor' }

describe('the auth settings', () => {
    it('are multi tenancy and the provider organizations, with the tenantSlug key, when nothing is set', () => {
        expect(authSettings({})).toEqual({
            tenancy: { kind: 'multi' },
            orgSource: { kind: 'provider' },
            tenantMetadataKey: 'tenantSlug',
            accountErasure: 'keep',
            secondFactor: { kind: 'off' },
            peopleDirectory: 'sign-in',
        })
        expect(authRequiredEnv({})).toEqual({})
    })

    it('keep the provider account on an erasure unless AUTH_ACCOUNT_ERASURE says delete', () => {
        expect(authSettings({}).accountErasure).toBe('keep')
        expect(authSettings({ AUTH_ACCOUNT_ERASURE: 'delete' }).accountErasure).toBe('delete')
        expect(() => authSettings({ AUTH_ACCOUNT_ERASURE: 'pseudonymise' })).toThrow(
            /AUTH_ACCOUNT_ERASURE must be one of keep, delete/,
        )
        // It needs nothing else, so the boot check asks for nothing more.
        expect(authRequiredEnv({ AUTH_ACCOUNT_ERASURE: 'delete' })).toEqual({})
    })

    it('record people at sign-in unless AUTH_PEOPLE_DIRECTORY says off', () => {
        expect(authSettings({}).peopleDirectory).toBe('sign-in')
        expect(authSettings({ AUTH_PEOPLE_DIRECTORY: 'off' }).peopleDirectory).toBe('off')
        expect(() => authSettings({ AUTH_PEOPLE_DIRECTORY: 'snapshot' })).toThrow(
            /AUTH_PEOPLE_DIRECTORY must be one of sign-in, off/,
        )
        // It needs nothing else, so the boot check asks for nothing more.
        expect(authRequiredEnv({ AUTH_PEOPLE_DIRECTORY: 'off' })).toEqual({})
    })

    it('read the tenant metadata key from AUTH_TENANT_METADATA_KEY', () => {
        expect(authSettings({ AUTH_TENANT_METADATA_KEY: 'siteSlug' }).tenantMetadataKey).toBe('siteSlug')
    })

    it('a single tenancy fixes the tenant alone: the organizations stay the provider', () => {
        const env = { AUTH_TENANCY: 'single', AUTH_TENANT_SLUG: 'harbor' }
        expect(authSettings(env)).toEqual({
            tenancy: { kind: 'single', tenantSlug: 'harbor' },
            orgSource: { kind: 'provider' },
            tenantMetadataKey: 'tenantSlug',
            accountErasure: 'keep',
            secondFactor: { kind: 'off' },
            peopleDirectory: 'sign-in',
        })
        expect(authRequiredEnv(env)).toEqual({ AUTH_TENANT_SLUG: 'auth-tenancy' })
    })

    it('a fixed org source places everyone in the home org, with none unless a role is given', () => {
        const env = {
            AUTH_TENANCY: 'single',
            AUTH_TENANT_SLUG: 'harbor',
            AUTH_ORG_SOURCE: 'fixed',
            AUTH_HOME_ORG_SLUG: 'depot',
        }
        expect(authSettings(env)).toEqual({
            tenancy: { kind: 'single', tenantSlug: 'harbor' },
            orgSource: { kind: 'fixed', homeOrgSlug: 'depot', role: 'none' },
            tenantMetadataKey: 'tenantSlug',
            accountErasure: 'keep',
            secondFactor: { kind: 'off' },
            peopleDirectory: 'sign-in',
        })
        expect(authSettings({ ...env, AUTH_DEFAULT_ROLE: 'restricted' }).orgSource).toEqual({
            kind: 'fixed',
            homeOrgSlug: 'depot',
            role: 'restricted',
        })
        expect(Object.keys(authRequiredEnv(env)).sort()).toEqual(['AUTH_HOME_ORG_SLUG', 'AUTH_TENANT_SLUG'])
        expect(authRequiredEnv({ AUTH_ORG_SOURCE: 'fixed' })).toEqual({ AUTH_HOME_ORG_SLUG: 'auth-tenancy' })
    })

    it('refuse a fixed org source with a multi tenancy: the provider metadata would be all that places a person', () => {
        expect(() => authSettings({ AUTH_ORG_SOURCE: 'fixed', AUTH_HOME_ORG_SLUG: 'depot' })).toThrow(
            /AUTH_ORG_SOURCE=fixed needs AUTH_TENANCY=single/,
        )
    })

    it.each([
        ['an unknown tenancy', { AUTH_TENANCY: 'one' }, /AUTH_TENANCY must be one of multi, single/],
        ['an unknown org source', { AUTH_ORG_SOURCE: 'none' }, /AUTH_ORG_SOURCE must be one of provider, fixed/],
        ['single without its slug', { AUTH_TENANCY: 'single' }, /AUTH_TENANCY=single needs AUTH_TENANT_SLUG/],
        ['fixed without its slug', { AUTH_ORG_SOURCE: 'fixed' }, /AUTH_ORG_SOURCE=fixed needs AUTH_HOME_ORG_SLUG/],
        [
            'a malformed org slug',
            { ...SINGLE, AUTH_ORG_SOURCE: 'fixed', AUTH_HOME_ORG_SLUG: 'Depot Org' },
            /needs AUTH_HOME_ORG_SLUG/,
        ],
        [
            'a default role that writes',
            { ...SINGLE, AUTH_ORG_SOURCE: 'fixed', AUTH_HOME_ORG_SLUG: 'depot', AUTH_DEFAULT_ROLE: 'member' },
            /AUTH_DEFAULT_ROLE must be one of none, restricted/,
        ],
        ['a tenant slug on a multi tenancy', { AUTH_TENANT_SLUG: 'harbor' }, /AUTH_TENANCY is multi/],
        ['a home org on the provider organizations', { AUTH_HOME_ORG_SLUG: 'depot' }, /AUTH_ORG_SOURCE is provider/],
        ['a default role on the provider organizations', { AUTH_DEFAULT_ROLE: 'none' }, /AUTH_ORG_SOURCE is provider/],
        // #90's single mode set both slugs from one switch; that deployment now names the org source too.
        [
            'the home org with a single tenancy alone',
            { AUTH_TENANCY: 'single', AUTH_TENANT_SLUG: 'harbor', AUTH_HOME_ORG_SLUG: 'depot' },
            /AUTH_ORG_SOURCE is provider/,
        ],
        ['a key that is not an identifier', { AUTH_TENANT_METADATA_KEY: 'a.b' }, /plain identifier/],
        ["a key naming an object's own machinery", { AUTH_TENANT_METADATA_KEY: '__proto__' }, /plain identifier/],
        ['the key a membership holds its role under', { AUTH_TENANT_METADATA_KEY: 'role' }, /must not be "role"/],
    ])('refuse %s', (_, env, message) => {
        expect(() => authSettings(env)).toThrow(message)
    })

    it('refuse a fixed org source that would hand everyone the staff org, unless the role is none', () => {
        const fixed = (role: 'none' | 'restricted', homeOrgSlug = 'depot') =>
            ({ kind: 'fixed', homeOrgSlug, role }) as const
        expect(fixedOrgProblem(fixed('restricted'), 'depot')).toMatch(/would wield manage-all/)
        expect(fixedOrgProblem(fixed('none'), 'depot')).toBeNull()
        expect(fixedOrgProblem(fixed('restricted', 'annex'), 'depot')).toBeNull()
        expect(fixedOrgProblem({ kind: 'provider' }, 'depot')).toBeNull()
    })

    it('require a second factor of no session by default, of all, or of those a scope of some matches', () => {
        expect(authSettings({}).secondFactor).toEqual({ kind: 'off' })
        expect(authSettings({ AUTH_SECOND_FACTOR: 'all' }).secondFactor).toEqual({ kind: 'all' })
        expect(
            authSettings({
                AUTH_SECOND_FACTOR: 'some',
                AUTH_SECOND_FACTOR_ORGS: ' ops, depot ,ops',
                AUTH_SECOND_FACTOR_ROLES: 'admin,staff',
                AUTH_SECOND_FACTOR_PEOPLE: 'app',
            }).secondFactor,
        ).toEqual({ kind: 'some', orgs: ['ops', 'depot'], roles: ['admin', 'staff'], people: true })
        expect(authSettings({ AUTH_SECOND_FACTOR: 'some', AUTH_SECOND_FACTOR_ROLES: 'admin' }).secondFactor).toEqual({
            kind: 'some',
            orgs: [],
            roles: ['admin'],
            people: false,
        })
        // Nothing to require is no setting, and there is nothing to set at cutover.
        expect(authRequiredEnv({ AUTH_SECOND_FACTOR: 'some' })).toEqual({})
    })

    it('refuse a second-factor setting that is half there, or means nothing', () => {
        expect(() => authSettings({ AUTH_SECOND_FACTOR: 'always' })).toThrow(
            /AUTH_SECOND_FACTOR must be one of off, all, some/,
        )
        expect(() => authSettings({ AUTH_SECOND_FACTOR: 'some' })).toThrow(/AUTH_SECOND_FACTOR=some needs a scope/)
        expect(() => authSettings({ AUTH_SECOND_FACTOR_ORGS: 'ops' })).toThrow(
            /AUTH_SECOND_FACTOR_ORGS is set but AUTH_SECOND_FACTOR is off/,
        )
        expect(() => authSettings({ AUTH_SECOND_FACTOR: 'all', AUTH_SECOND_FACTOR_PEOPLE: 'app' })).toThrow(
            /AUTH_SECOND_FACTOR_PEOPLE is set but AUTH_SECOND_FACTOR is all/,
        )
        const some = { AUTH_SECOND_FACTOR: 'some' }
        expect(() => authSettings({ ...some, AUTH_SECOND_FACTOR_ORGS: 'Ops' })).toThrow(
            /must list org slugs \(got "Ops"\)/,
        )
        expect(() => authSettings({ ...some, AUTH_SECOND_FACTOR_ROLES: 'owner' })).toThrow(/must list roles/)
        expect(() => authSettings({ ...some, AUTH_SECOND_FACTOR_PEOPLE: 'yes' })).toThrow(/must be app/)
        const fixed = {
            AUTH_TENANCY: 'single',
            AUTH_TENANT_SLUG: 'harbor',
            AUTH_ORG_SOURCE: 'fixed',
            AUTH_HOME_ORG_SLUG: 'depot',
        }
        expect(() => authSettings({ ...fixed, ...some, AUTH_SECOND_FACTOR_ROLES: 'none' })).toThrow(
            /mean nothing under AUTH_ORG_SOURCE=fixed/,
        )
        expect(authSettings({ ...fixed, ...some, AUTH_SECOND_FACTOR_PEOPLE: 'app' }).secondFactor).toMatchObject({
            people: true,
        })
    })
})
