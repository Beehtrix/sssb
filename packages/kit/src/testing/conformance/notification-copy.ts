import { expect } from 'vitest'
import enFramework from '../../i18n/messages/en.json'
import esFramework from '../../i18n/messages/es.json'
import { LOCALES, type Locale } from '../../core/locale'
import {
    kindLabelPath,
    type NotificationCopy,
    type NotificationKind,
    type NotificationPayload,
    notificationCopy,
} from '../../core/notifications'
import { composeMessages, type MessageTree } from '../../i18n/messages'
import type { CheckImpl } from './types'

// The seams are imported when a test runs, not when the suite is collected, so a seam that fails to load fails these
// checks by name instead of the whole file (as ./i18n.ts does).
const seamMessages = () => import('@sssb/app-config/messages')
const seamNotifications = () => import('@sssb/app-config/notifications')

const FRAMEWORK: Readonly<Record<Locale, MessageTree>> = { en: enFramework, es: esFramework }

/** The string at `path` (`namespace.key`) in `catalog`, or undefined. */
export function messageAt(catalog: MessageTree, path: string): string | undefined {
    let node: unknown = catalog
    for (const part of path.split('.')) {
        if (typeof node !== 'object' || node === null || !Object.hasOwn(node, part)) return undefined
        node = (node as Record<string, unknown>)[part]
    }
    return typeof node === 'string' ? node : undefined
}

/**
 * A payload that stands in for any kind's: every property it is asked for is the stand-in again, which reads as the
 * text `sample` (and `NaN` as a number), can be called, and is not a promise. The copy function is run with it, so the
 * check reads the keys the function names without the app writing a sample payload for each kind. A copy function that
 * picks its keys by the payload's values (`p.status === 'failed'`) is answered for the branch a stand-in takes; the
 * others are the app's own tests'.
 */
export function standInPayload(): NotificationPayload {
    const target = function standIn() {}
    const proxy: unknown = new Proxy(target, {
        get(_target, property) {
            if (property === Symbol.toPrimitive) return (hint: string) => (hint === 'number' ? Number.NaN : 'sample')
            if (property === 'toString' || property === 'toJSON') return () => 'sample'
            if (property === 'valueOf') return () => 'sample'
            if (property === 'then') return undefined
            return proxy
        },
        apply: () => proxy,
    })
    return proxy as NotificationPayload
}

const COPY_KEYS = ['titleKey', 'bodyKey', 'smsKey', 'subjectKey', 'actionKey'] as const

/** The full paths the copy names, `<namespace>.<key>`, or the problem with each key that is not a string. */
function copyPaths(kind: NotificationKind, copy: NotificationCopy): { paths: string[]; problems: string[] } {
    const paths: string[] = []
    const problems: string[] = []
    for (const field of COPY_KEYS) {
        const key: unknown = copy[field]
        if (field === 'actionKey' && key === undefined) continue
        if (typeof key !== 'string' || key === '') {
            problems.push(`${kind}: its copy's ${field} is not a key (${typeof key}) for a stand-in payload`)
            continue
        }
        paths.push(`${copy.namespace}.${key}`)
    }
    return { paths, problems }
}

/**
 * What is missing from `catalogs` (each locale's composed catalog) for `kinds`: the preferences label
 * (`kindLabelPath`, the path the grid asks for) and every key the kind's copy names for `payloadsFor(kind)`, in every
 * locale. A copy function that throws is a problem too, named with its error.
 */
export function notificationCopyProblems(
    kinds: readonly NotificationKind[],
    catalogs: Readonly<Record<string, MessageTree>>,
    options: {
        labels: boolean
        payloadsFor: (kind: NotificationKind) => readonly NotificationPayload[]
        copyOf?: (kind: NotificationKind, payload: NotificationPayload) => NotificationCopy
    },
): string[] {
    const copyOf = options.copyOf ?? notificationCopy
    const problems: string[] = []
    for (const kind of kinds) {
        const paths = new Set<string>()
        if (options.labels) paths.add(kindLabelPath(kind))
        for (const payload of options.payloadsFor(kind)) {
            let copy: NotificationCopy
            try {
                copy = copyOf(kind, payload)
            } catch (error) {
                problems.push(
                    `${kind}: its copy function threw for a stand-in payload (${error instanceof Error ? error.message : String(error)}); ` +
                        'the check reads its keys by calling it, so a copy function must not depend on the payload to name them',
                )
                continue
            }
            const named = copyPaths(kind, copy)
            problems.push(...named.problems)
            for (const path of named.paths) paths.add(path)
        }
        for (const [locale, catalog] of Object.entries(catalogs)) {
            for (const path of paths) {
                if (messageAt(catalog, path) === undefined) problems.push(`${locale}: ${kind} needs ${path}`)
            }
        }
    }
    return problems
}

/**
 * `notification-copy`: every notification kind the app registers (`appNotificationKinds`, in its notifications seam)
 * has, in every locale, the preferences grid's label (`appNotifications.kind<Name>`: `kindLabelPath`, which the grid
 * itself calls) and every key its `appNotificationCopy` names (`titleKey`, `bodyKey`, `smsKey`, `subjectKey`, and
 * `actionKey` where it has one), in the COMPOSED catalog. Without them the grid shows the raw key, and the bell, the
 * email and the SMS a missing message, which no other check sees: i18n parity compares en with es, never with what the
 * notification code asks for (safeinsights/sssb#717). The keys are read by calling the copy function with a stand-in
 * payload (`standInPayload`), so the app declares nothing more. The framework's own kinds are held by the kit's tests.
 */
export const notificationCopyCheck: CheckImpl = {
    tests: {
        "every app notification kind's preferences label is in every locale": async () => {
            const [{ appNotificationKinds }, catalogs] = await Promise.all([seamNotifications(), composedCatalogs()])
            expect(
                notificationCopyProblems(appNotificationKinds, catalogs, { labels: true, payloadsFor: () => [] }),
            ).toEqual([])
        },
        "every key an app notification kind's copy names is in every locale": async () => {
            const [{ appNotificationKinds }, catalogs] = await Promise.all([seamNotifications(), composedCatalogs()])
            expect(
                notificationCopyProblems(appNotificationKinds, catalogs, {
                    labels: false,
                    payloadsFor: () => [standInPayload()],
                }),
            ).toEqual([])
        },
    },
}

/** Each locale's catalog as the app ships it: the framework's with the app's over it. */
async function composedCatalogs(): Promise<Record<Locale, MessageTree>> {
    const { loadAppMessages } = await seamMessages()
    const entries = await Promise.all(
        LOCALES.map(
            async (locale) =>
                [
                    locale,
                    composeMessages({ framework: FRAMEWORK[locale], app: await loadAppMessages(locale) }),
                ] as const,
        ),
    )
    return Object.fromEntries(entries) as Record<Locale, MessageTree>
}
