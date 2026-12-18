import * as identitySeam from '@sssb/app-config/identity'

/**
 * The locales SSSB ships its own copy in (`@sssb/kit/i18n/messages/<locale>.json`). An app's active set is chosen from
 * these: a language SSSB has no catalog for would show the framework's screens in no language at all, so adding one
 * means adding SSSB's catalog for it first (safeinsights/sssb#118).
 */
export const SUPPORTED_LOCALES = ['en', 'es'] as const
/** A locale SSSB ships copy in. Whether the app serves it is `isLocale`, against the active set `LOCALES`. */
export type Locale = (typeof SUPPORTED_LOCALES)[number]

/** The active locale set: at least one locale, the default first among equals, none twice. */
export interface LocaleSet {
    readonly locales: readonly [Locale, ...Locale[]]
    readonly defaultLocale: Locale
}

/**
 * The active set an app registers through its identity seam's optional `locales` and `defaultLocale` exports
 * (`@sssb/app-config/identity`), checked: a set that is empty, names a locale twice or one SSSB ships no copy in, or a
 * default outside it, throws, naming what is wrong. With no `locales`, every supported locale; with no
 * `defaultLocale`, the set's first.
 */
export function resolveLocaleSet(locales: unknown, defaultLocale: unknown): LocaleSet {
    const where = "the identity seam's (src/app-config/identity.ts)"
    const set: readonly unknown[] = locales === undefined ? SUPPORTED_LOCALES : (locales as readonly unknown[])
    if (!Array.isArray(set) || set.length === 0) {
        throw new Error(`SSSB locales: ${where} \`locales\` must be a non-empty array`)
    }
    for (const locale of set) {
        if (!(SUPPORTED_LOCALES as readonly unknown[]).includes(locale)) {
            throw new Error(
                `SSSB locales: ${where} \`locales\` names ${JSON.stringify(locale)}, which SSSB ships no copy in ` +
                    `(supported: ${SUPPORTED_LOCALES.join(', ')})`,
            )
        }
    }
    const twice = set.find((locale, index) => set.indexOf(locale) !== index)
    if (twice !== undefined) {
        throw new Error(`SSSB locales: ${where} \`locales\` names ${JSON.stringify(twice)} twice`)
    }
    const chosen = defaultLocale === undefined ? set[0] : defaultLocale
    if (!set.includes(chosen)) {
        throw new Error(
            `SSSB locales: ${where} \`defaultLocale\` ${JSON.stringify(chosen)} is not one of its \`locales\``,
        )
    }
    return { locales: [...set] as unknown as LocaleSet['locales'], defaultLocale: chosen as Locale }
}

// Read through the namespace, as the jobs seam's `jobNotify` is, so an identity seam without the exports still builds.
const seam = identitySeam as Record<string, unknown>
const active = resolveLocaleSet(seam['locales'], seam['defaultLocale'])

/** The locales the app serves, in its order: what routing accepts, a person may choose, and the checks hold to copy. */
export const LOCALES: LocaleSet['locales'] = active.locales
/** The locale a request, a person or a job with none of its own (or one the app does not serve) is given. */
export const DEFAULT_LOCALE: Locale = active.defaultLocale

/** Whether `value` is a locale the app serves (one of `LOCALES`). */
export function isLocale(value: unknown): value is Locale {
    return (LOCALES as readonly unknown[]).includes(value)
}
