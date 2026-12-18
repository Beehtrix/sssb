import {
    isDateElement,
    isLiteralElement,
    isNumberElement,
    isPluralElement,
    isPoundElement,
    isSelectElement,
    isTagElement,
    isTimeElement,
    type MessageFormatElement,
    parse,
} from '@formatjs/icu-messageformat-parser'
import { expect } from 'vitest'
import enFramework from '../../i18n/messages/en.json'
import esFramework from '../../i18n/messages/es.json'
import { DEFAULT_LOCALE, LOCALES, type Locale } from '../../core/locale'
import { composeMessages, type MessageTree } from '../../i18n/messages'
import { FRAMEWORK_NAMESPACES } from '../../i18n/namespaces'
import type { CheckImpl } from './types'

// The app's half of the catalog arrives through the seam, imported when a test runs rather than when the suite is
// collected, so a seam that fails to load fails its checks by name instead of the whole file.
const seamMessages = () => import('@sssb/app-config/messages')

const FRAMEWORK: Readonly<Record<Locale, MessageTree>> = { en: enFramework, es: esFramework }

/** The app's own catalog in each locale it serves (`LOCALES`): a locale it does not serve needs no catalog. */
async function appCatalogs(): Promise<Readonly<Record<string, MessageTree>>> {
    const { loadAppMessages } = await seamMessages()
    return Object.fromEntries(await Promise.all(LOCALES.map(async (l) => [l, await loadAppMessages(l)] as const)))
}

/** The app catalog's top-level keys, sorted: its own namespaces, and the framework namespaces it overrides keys in. */
const appCatalogProblems = (app: MessageTree, appNamespaces: readonly string[], locale: string): string[] => {
    const framework: readonly string[] = FRAMEWORK_NAMESPACES
    const problems: string[] = []
    for (const ns of appNamespaces)
        if (!(ns in app)) problems.push(`${locale}: ${ns} is in APP_NAMESPACES, not in the catalog`)
    for (const key of Object.keys(app)) {
        if (!appNamespaces.includes(key) && !framework.includes(key)) {
            problems.push(`${locale}: ${key} is neither in APP_NAMESPACES nor a framework namespace`)
        }
    }
    return problems
}

/**
 * `i18n-partition`: the framework/app namespace partition (ADR-0012), and it is PHYSICAL: the framework's catalog holds
 * exactly its own namespaces, the app's holds its own (APP_NAMESPACES) and may hold a framework namespace only to
 * override keys in it (`overrideProblems`), the two lists are DISJOINT, and the composed catalog's top-level keys are
 * exactly their union — so no namespace is orphaned or served twice. (en/es parity is `i18n-parity`.)
 */
export const i18nPartition: CheckImpl = {
    tests: {
        'FRAMEWORK and APP namespaces are disjoint': async () => {
            const { APP_NAMESPACES } = await seamMessages()
            const app: readonly string[] = APP_NAMESPACES
            expect(FRAMEWORK_NAMESPACES.filter((ns) => app.includes(ns))).toEqual([])
        },
        "the framework catalog's top-level keys are exactly FRAMEWORK_NAMESPACES": () => {
            expect(Object.keys(enFramework).sort()).toEqual([...FRAMEWORK_NAMESPACES].sort())
        },
        "the app catalog's top-level keys are APP_NAMESPACES, and framework namespaces it overrides": async () => {
            const { APP_NAMESPACES } = await seamMessages()
            const app = await appCatalogs()
            const problems = LOCALES.flatMap((locale) => appCatalogProblems(app[locale]!, APP_NAMESPACES, locale))
            expect(problems).toEqual([])
        },
        "the app's overrides replace framework messages, in every locale, with no argument or tag the framework lacks":
            async () => {
                expect(overrideProblems(FRAMEWORK, await appCatalogs())).toEqual([])
            },
        "the COMPOSED catalog's top-level keys are exactly FRAMEWORK ∪ APP": async () => {
            const { APP_NAMESPACES, loadAppMessages } = await seamMessages()
            const union = [...FRAMEWORK_NAMESPACES, ...APP_NAMESPACES].sort()
            const composed = composeMessages({
                framework: FRAMEWORK[DEFAULT_LOCALE],
                app: await loadAppMessages(DEFAULT_LOCALE),
            })
            expect(Object.keys(composed).sort()).toEqual(union)
        },
    },
}

function flatten(tree: MessageTree, prefix = ''): Map<string, string> {
    const out = new Map<string, string>()
    for (const [key, value] of Object.entries(tree)) {
        const at = prefix ? `${prefix}.${key}` : key
        if (typeof value === 'string') out.set(at, value)
        else for (const [k, v] of flatten(value, at)) out.set(k, v)
    }
    return out
}

/**
 * What a translation of `message` must keep, as sorted strings: each argument with its type (`count:plural`,
 * `name:argument`, `d:date`), including arguments nested inside a plural or select branch, and each tag (`<b>`).
 * Branch text is text, a quoted `'{literal}'` is text, and branch keys are not compared (Spanish and English need
 * different plural categories). It is a set: an argument used in one branch of one side and in every branch of the
 * other matches. Throws when `message` is not ICU.
 */
export function icuSignature(message: string): string[] {
    const found = new Set<string>()
    const visit = (elements: MessageFormatElement[]): void => {
        for (const element of elements) {
            if (isLiteralElement(element) || isPoundElement(element)) continue
            if (isTagElement(element)) {
                found.add(`<${element.value}>`)
                visit(element.children)
                continue
            }
            const type = isPluralElement(element)
                ? element.pluralType === 'ordinal'
                    ? 'selectordinal'
                    : 'plural'
                : isSelectElement(element)
                  ? 'select'
                  : isNumberElement(element)
                    ? 'number'
                    : isDateElement(element)
                      ? 'date'
                      : isTimeElement(element)
                        ? 'time'
                        : 'argument'
            found.add(`${element.value}:${type}`)
            if (isPluralElement(element) || isSelectElement(element)) {
                for (const option of Object.values(element.options)) visit(option.value)
            }
        }
    }
    visit(parse(message))
    return [...found].sort()
}

function signatureOrError(message: string): string[] | string {
    try {
        return icuSignature(message)
    } catch (error) {
        return `does not parse as ICU (${(error as Error).message})`
    }
}

/**
 * The `{name}` placeholder names in a value that is not ICU, sorted: what a raw pair (a value read with next-intl's
 * `t.raw()`, such as markup, JSON or a template) must still agree on.
 */
const rawPlaceholderNames = (value: string) => [...new Set([...value.matchAll(/\{(\w+)/g)].map((m) => m[1]!))].sort()

/**
 * Every way `es` is not a faithful counterpart of `en`: a key on one side only, or a message whose signature differs.
 * A pair that parses as ICU on NEITHER side is a raw value (`t.raw()`), compared by its `{name}` placeholder names
 * only; a pair that parses on exactly one side fails, naming the side that does not.
 */
export function parityProblems(en: MessageTree, es: MessageTree): string[] {
    const enFlat = flatten(en)
    const esFlat = flatten(es)
    const problems: string[] = []
    for (const key of enFlat.keys()) if (!esFlat.has(key)) problems.push(`${key}: missing from es`)
    for (const key of esFlat.keys()) if (!enFlat.has(key)) problems.push(`${key}: missing from en`)
    for (const [key, enMsg] of enFlat) {
        const esMsg = esFlat.get(key)
        if (esMsg === undefined) continue
        const enSig = signatureOrError(enMsg)
        const esSig = signatureOrError(esMsg)
        if (typeof enSig === 'string' && typeof esSig === 'string') {
            const enRaw = rawPlaceholderNames(enMsg)
            const esRaw = rawPlaceholderNames(esMsg)
            if (enRaw.join() !== esRaw.join()) {
                problems.push(
                    `${key}: a raw value (ICU on neither side) with en {${enRaw.join(', ')}}, es {${esRaw.join(', ')}}`,
                )
            }
        } else if (typeof enSig === 'string') {
            problems.push(`${key}: en ${enSig}, while es parses`)
        } else if (typeof esSig === 'string') {
            problems.push(`${key}: es ${esSig}, while en parses`)
        } else if (enSig.join() !== esSig.join()) {
            problems.push(`${key}: en has [${enSig.join(', ')}], es has [${esSig.join(', ')}]`)
        }
    }
    return problems
}

/** Argument types that format the same kind of value: a number, or an instant. */
const NUMERIC = new Set(['number', 'plural', 'selectordinal'])
const TEMPORAL = new Set(['date', 'time'])

/**
 * Whether an override may format, as `type`, an argument the framework formats as `given`: as itself; as a plain
 * `{name}` or a `select`, which take any value; or as another type over the same kind of value (`{count, number}`
 * where the framework writes a plural of `count`).
 */
function formats(given: string, type: string): boolean {
    // A plain `{name}` prints the value, which a Date (what the framework passes a `date` or `time`) cannot be.
    if (type === given || type === 'select' || (type === 'argument' && !TEMPORAL.has(given))) return true
    return (NUMERIC.has(given) && NUMERIC.has(type)) || (TEMPORAL.has(given) && TEMPORAL.has(type))
}

/**
 * Every way an app's override of the framework's copy would not work (safeinsights/sssb#517). An override is a key,
 * under a framework namespace in the app's catalog, that replaces the framework's message of that key. It must:
 * - name a message the framework's catalog has (a key the framework never reads would be dead copy, and a typo);
 * - be overridden in every locale, so no person reads the app's wording in one language and the framework's in another;
 * - use no argument or tag the framework does not pass, and format each argument it uses as a value the framework
 *   passes can be formatted (`formats`); it may drop the framework's arguments and tags. A framework message that is
 *   not ICU (read with `t.raw()`) is compared by its `{name}` placeholders the same way;
 * - be written with no dot inside a key, which next-intl would never find.
 * `framework` and `app` are each one catalog per locale; the app's own namespaces are not looked at.
 */
export function overrideProblems(
    framework: Readonly<Record<string, MessageTree>>,
    app: Readonly<Record<string, MessageTree>>,
): string[] {
    const namespaces: readonly string[] = FRAMEWORK_NAMESPACES
    // A key segment holding a dot is refused: flattened, it reads as the nested key it imitates, while next-intl, which
    // splits a key on its dots, never finds it, so the framework's message would be served.
    const dotted: string[] = []
    // A value that is neither a message nor a group of them (a number, `true`, a list), or an empty group where the
    // framework has a message, would replace the framework's message with one next-intl cannot render, so the page
    // would show the key. An empty group over a group of the framework's changes nothing.
    const notMessages: string[] = []
    const isTree = (value: unknown): value is MessageTree =>
        typeof value === 'object' && value !== null && !Array.isArray(value)
    const overridesOf = (tree: MessageTree, locale: string): Map<string, string> => {
        const out = new Map<string, string>()
        const kit = flatten(framework[locale] ?? {})
        const walk = (node: MessageTree, prefix: string) => {
            for (const [key, value] of Object.entries(node)) {
                const at = `${prefix}.${key}`
                if (key.includes('.')) dotted.push(at)
                else if (typeof value === 'string') out.set(at, value)
                else if (!isTree(value)) notMessages.push(at)
                else if (Object.keys(value).length === 0 && typeof kit.get(at) === 'string') notMessages.push(at)
                else walk(value, at)
            }
        }
        for (const [ns, value] of Object.entries(tree)) {
            if (!namespaces.includes(ns)) continue
            if (typeof value === 'string') out.set(ns, value)
            else if (isTree(value)) walk(value, ns)
            else notMessages.push(ns)
        }
        return out
    }
    const locales = Object.keys(app)
    const byLocale = new Map(locales.map((locale) => [locale, overridesOf(app[locale]!, locale)]))
    const problems: string[] = [
        ...[...new Set(dotted)].map((key) => `${key}: a key segment holds a dot, which next-intl never finds`),
        ...[...new Set(notMessages)].map((key) => `${key}: is neither a message nor a group of messages`),
    ]
    const every = new Set([...byLocale.values()].flatMap((overrides) => [...overrides.keys()]))
    for (const key of [...every].sort()) {
        const missing = locales.filter((locale) => !byLocale.get(locale)!.has(key))
        if (missing.length > 0) problems.push(`${key}: overridden in some locales, not in ${missing.join(', ')}`)
    }
    for (const locale of locales) {
        const kit = flatten(framework[locale] ?? {})
        for (const [key, message] of byLocale.get(locale)!) {
            const original = kit.get(key)
            if (original === undefined) {
                problems.push(`${locale} ${key}: the framework's catalog has no such message to override`)
                continue
            }
            const originalSig = signatureOrError(original)
            if (typeof originalSig === 'string') {
                const passed = new Set(rawPlaceholderNames(original))
                const extra = rawPlaceholderNames(message).filter((name) => !passed.has(name))
                if (extra.length > 0) {
                    problems.push(`${locale} ${key}: {${extra.join(', ')}} is not a placeholder the framework fills`)
                }
                continue
            }
            const sig = signatureOrError(message)
            if (typeof sig === 'string') {
                problems.push(`${locale} ${key}: the override ${sig}, while the framework's message parses`)
                continue
            }
            const passed = new Map<string, Set<string>>()
            for (const entry of originalSig) {
                if (entry.startsWith('<')) continue
                const [name, type] = entry.split(':') as [string, string]
                passed.set(name, (passed.get(name) ?? new Set()).add(type))
            }
            const extra = sig.filter((entry) => {
                if (entry.startsWith('<')) return !originalSig.includes(entry)
                const [name, type] = entry.split(':') as [string, string]
                const types = passed.get(name)
                return types === undefined || ![...types].some((given) => formats(given, type))
            })
            if (extra.length > 0) {
                problems.push(`${locale} ${key}: [${extra.join(', ')}] is not passed by the framework`)
            }
        }
    }
    return problems
}

function expectParity(en: MessageTree, es: MessageTree): void {
    expect(parityProblems(en, es)).toEqual([])
}

/**
 * `i18n-parity`: en/es parity over the COMPOSED catalog (the framework half + the app half, which arrives through the
 * ADR-0012 seam). The catalogs are physically split, but what ships to the user is the merge — so that is what must
 * stay key- and placeholder-identical: the same arguments, each of the same type (inside plural and select
 * branches too), and the same tags (`icuSignature`). A raw value, ICU on neither side, keeps its `{name}` placeholders. The framework half is checked on its own too, so the package carries a
 * truthful guarantee independent of whatever app consumes it.
 */
export const i18nParity: CheckImpl = {
    tests: {
        'the framework catalog has identical key sets and ICU placeholders': () => {
            expectParity(enFramework, esFramework)
        },
        'the COMPOSED catalog (framework + app) has identical key sets and ICU placeholders': async () => {
            const app = await appCatalogs()
            const composed = (locale: Locale) => composeMessages({ framework: FRAMEWORK[locale], app: app[locale]! })
            for (const locale of LOCALES.filter((l) => l !== DEFAULT_LOCALE)) {
                expectParity(composed(DEFAULT_LOCALE), composed(locale))
            }
        },
    },
}
