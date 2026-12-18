import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PeopleDirectoryPerson, PeopleDirectoryRule } from '../core/people-directory'
import type { DbPort } from '../ports/db'

/**
 * The app's rule for whom the people directory records under a fixed org source (`peopleDirectoryRecords`,
 * safeinsights/sssb#474), on its abilities seam, its server-only seam (safeinsights/sssb#558), or both: found only
 * where a seam exports a function.
 */
const seam = vi.hoisted(() => ({ rule: undefined as unknown, server: undefined as unknown }))
vi.mock('@sssb/app-config/abilities', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    get peopleDirectoryRecords() {
        return seam.rule
    },
}))
vi.mock('@sssb/app-config/server', () => ({
    get peopleDirectoryRecords() {
        return seam.server
    },
}))

beforeEach(() => {
    seam.rule = undefined
    seam.server = undefined
})

const PERSON: PeopleDirectoryPerson = { userId: 'fixture-crew', tenantSlug: 'harbor', orgSlug: 'depot', role: 'none' }
const CTX = { db: {} as DbPort }

describe("the app's people-directory rule", () => {
    it('is none when neither seam exports one, or one exports something that is not a function', async () => {
        const { appPeopleDirectoryRule } = await import('./people-directory')
        expect(await appPeopleDirectoryRule()).toBeUndefined()
        seam.rule = true
        seam.server = 'yes'
        expect(await appPeopleDirectoryRule()).toBeUndefined()
    })

    it('is the function a seam exports, when only one does', async () => {
        const { appPeopleDirectoryRule } = await import('./people-directory')
        const rule = () => true
        seam.rule = rule
        expect(await appPeopleDirectoryRule()).toBe(rule)
        seam.rule = undefined
        seam.server = rule
        expect(await appPeopleDirectoryRule()).toBe(rule)
    })

    it('with both, admits whom either admits with `true`, asking the server-only seam first', async () => {
        const { appPeopleDirectoryRule } = await import('./people-directory')
        const asked: string[] = []
        const server: PeopleDirectoryRule = (person) => {
            asked.push('server')
            return person.userId === 'fixture-admin' ? true : undefined
        }
        const abilities: PeopleDirectoryRule = async (person) => {
            asked.push('abilities')
            return person.userId === 'fixture-crew' ? true : false
        }
        seam.server = server
        seam.rule = abilities
        const rule = (await appPeopleDirectoryRule())!
        expect(await rule({ ...PERSON, userId: 'fixture-admin' }, CTX)).toBe(true)
        expect(asked).toEqual(['server'])
        expect(await rule(PERSON, CTX)).toBe(true)
        expect(await rule({ ...PERSON, userId: 'fixture-stranger' }, CTX)).toBeUndefined()
        expect(asked).toEqual(['server', 'server', 'abilities', 'server', 'abilities'])
    })

    it('asks one function exported from both seams once', async () => {
        const { appPeopleDirectoryRule } = await import('./people-directory')
        let asked = 0
        const rule: PeopleDirectoryRule = () => {
            asked += 1
            return false
        }
        seam.server = rule
        seam.rule = rule
        expect(await (await appPeopleDirectoryRule())!(PERSON, CTX)).toBe(false)
        expect(asked).toBe(1)
    })

    it('with both, admits only on `true`, never on another truthy answer', async () => {
        const { appPeopleDirectoryRule } = await import('./people-directory')
        seam.server = () => 'yes' as unknown as boolean
        seam.rule = () => 1 as unknown as boolean
        expect(await (await appPeopleDirectoryRule())!(PERSON, CTX)).toBeUndefined()
    })

    it('with both, a throw from either is the rule’s throw', async () => {
        const { appPeopleDirectoryRule } = await import('./people-directory')
        seam.server = () => {
            throw new Error('the deployment’s list is unreadable')
        }
        seam.rule = () => true
        await expect((await appPeopleDirectoryRule())!(PERSON, CTX)).rejects.toThrow(/unreadable/)
        seam.server = () => false
        seam.rule = () => {
            throw new Error('the app’s own table is unreadable')
        }
        await expect((await appPeopleDirectoryRule())!(PERSON, CTX)).rejects.toThrow(/own table/)
    })
})
