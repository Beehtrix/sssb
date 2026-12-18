import { describe, expect, it } from 'vitest'
import { LOCALES } from '@sssb/kit/core/locale'
import type { MessageTree } from '@sssb/kit/i18n/messages'
import enApp from '../../messages/en.json'
import esApp from '../../messages/es.json'
import { MESSAGES } from './messages'

/** Every message of a catalog, by its dotted key. */
function leaves(tree: MessageTree, prefix = ''): [string, string][] {
    return Object.entries(tree).flatMap(([key, value]) => {
        const at = prefix ? `${prefix}.${key}` : key
        return typeof value === 'string' ? [[at, value] as [string, string]] : leaves(value, at)
    })
}

describe("the static demo's catalog", () => {
    it('has a catalog for each locale the app serves, and none for another', () => {
        expect(Object.keys(MESSAGES).sort()).toEqual([...LOCALES].sort())
    })

    it("serves every message of the app's catalog as the app wrote it, a framework key it overrides included", () => {
        for (const [locale, app] of [
            ['en', enApp],
            ['es', esApp],
        ] as const) {
            const served = new Map(leaves(MESSAGES[locale]!))
            for (const [key, message] of leaves(app)) expect(served.get(key), `${locale} ${key}`).toBe(message)
        }
    })
})

describe("the showcase's override of the framework's sign-in subtitle", () => {
    it('is what the static demo serves, in place of the framework message', () => {
        expect(MESSAGES.en!.auth).toMatchObject({ signInSubtitle: enApp.auth.signInSubtitle })
        expect(MESSAGES.es!.auth).toMatchObject({ signInSubtitle: esApp.auth.signInSubtitle })
    })
})
