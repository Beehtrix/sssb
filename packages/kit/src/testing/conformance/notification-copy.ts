import { expect } from 'vitest'
import enFramework from '../../i18n/messages/en.json'
import esFramework from '../../i18n/messages/es.json'
import { LOCALES, type Locale } from '../../core/locale'
import {
    FRAMEWORK_NOTIFICATION_KINDS,
    kindLabelPath,
    NOTIFICATION_CHANNELS_IN_USE,
    NOTIFICATION_KINDS,
    type NotificationChannel,
    type NotificationCopy,
    type NotificationKind,
    type NotificationPayload,
    notificationCopy,
} from '../../core/notifications'
import { composeMessages, type MessageTree } from '../../i18n/messages'
import type { CheckImpl } from './types'

// The messages seam is imported when a test runs, not when the suite is collected, so a seam that fails to load fails
// these checks by name instead of the whole file (as ./i18n.ts does).
const seamMessages = () => import('@sssb/app-config/messages')

/**
 * The kinds the app registers: the registry less the framework's own. Read from the core, never from the notifications
 * seam, which only `core/notifications.ts` may name (`core/notification-email-html.test.ts` holds that).
 */
const appKinds = (): NotificationKind[] =>
    NOTIFICATION_KINDS.filter((kind) => !(FRAMEWORK_NOTIFICATION_KINDS as readonly string[]).includes(kind))

const FRAMEWORK: Readonly<Record<Locale, MessageTree>> = { en: enFramework, es: esFramework }

/** The message at `path` (`namespace.key`) in `catalog`, or undefined: an empty string is no message. */
export function messageAt(catalog: MessageTree, path: string): string | undefined {
    let node: unknown = catalog
    for (const part of path.split('.')) {
        if (typeof node !== 'object' || node === null || !Object.hasOwn(node, part)) return undefined
        node = (node as Record<string, unknown>)[part]
    }
    return typeof node === 'string' && node !== '' ? node : undefined
}

/** The most times one stand-in is read before it throws: a copy function that loops on it ends, and fails by name. */
export const STAND_IN_READS = 10_000

/**
 * A payload that stands in for any kind's: every property it is asked for is the stand-in again, which reads as the
 * text `sample` (and `NaN` as a number), can be called, and is not a promise. The copy function is run with it, so the
 * check reads the keys the function names without the app writing a sample payload for each kind. A copy function that
 * picks its keys by the payload's values (`p.status === 'failed'`) is answered for the branch a stand-in takes; the
 * others are the app's own tests'.
 */
export function standInPayload(): NotificationPayload {
    let reads = 0
    const read = () => {
        reads += 1
        if (reads > STAND_IN_READS) {
            throw new Error(`the stand-in payload was read more than ${STAND_IN_READS} times, as a loop over it would`)
        }
    }
    const target = function standIn() {}
    const proxy: unknown = new Proxy(target, {
        get(_target, property) {
            read()
            if (property === Symbol.toPrimitive) return (hint: string) => (hint === 'number' ? Number.NaN : 'sample')
            if (property === 'toString' || property === 'toJSON') return () => 'sample'
            if (property === 'valueOf') return () => 'sample'
            if (property === 'then') return undefined
            return proxy
        },
        apply: () => {
            read()
            return proxy
        },
    })
    return proxy as NotificationPayload
}

type CopyField = 'titleKey' | 'bodyKey' | 'smsKey' | 'subjectKey' | 'actionKey'

/**
 * The copy's keys a notification out on `channels` resolves, as the fan-out (`server-lib/notify.ts`) and the static
 * demo (`demo-static/world.ts`) ask for them: the title and the body in the bell and in the email, the subject and the
 * link's label (`actionKey`, where the copy has one) in the email, `smsKey` in the SMS.
 */
export function copyFieldsFor(channels: readonly NotificationChannel[]): CopyField[] {
    const fields: CopyField[] = []
    if (channels.includes('in_app') || channels.includes('email')) fields.push('titleKey', 'bodyKey')
    if (channels.includes('email')) fields.push('subjectKey', 'actionKey')
    if (channels.includes('sms')) fields.push('smsKey')
    return fields
}

/** The full paths the copy names, `<namespace>.<key>`, or the problem with each key that is not a string. */
function copyPaths(
    kind: NotificationKind,
    copy: NotificationCopy,
    channels: readonly NotificationChannel[],
): { paths: string[]; problems: string[] } {
    const paths: string[] = []
    const problems: string[] = []
    for (const field of copyFieldsFor(channels)) {
        const key: unknown = copy[field]
        if (field === 'actionKey' && key === undefined) continue
        if (typeof key !== 'string' || key === '') {
            problems.push(`${kind}: its copy's ${field} is not a key (${JSON.stringify(key) ?? typeof key})`)
            continue
        }
        paths.push(`${copy.namespace}.${key}`)
    }
    return { paths, problems }
}

/**
 * What is missing from `catalogs` (each locale's composed catalog) for `kinds`: the preferences label
 * (`kindLabelPath`, the path the grid asks for) and every key the kind's copy names for `payloadsFor(kind)` that a
 * notification out on `channels` resolves (`copyFieldsFor`), in every locale. A copy function that throws is a problem
 * too, named with its error.
 */
export function notificationCopyProblems(
    kinds: readonly NotificationKind[],
    catalogs: Readonly<Record<string, MessageTree>>,
    options: {
        labels: boolean
        payloadsFor: (kind: NotificationKind) => readonly NotificationPayload[]
        /** The channels the kinds go out on: the app's own (`NOTIFICATION_CHANNELS_IN_USE`) unless given. */
        channels?: readonly NotificationChannel[]
        copyOf?: (kind: NotificationKind, payload: NotificationPayload) => NotificationCopy
    },
): string[] {
    const copyOf = options.copyOf ?? notificationCopy
    const channels = options.channels ?? NOTIFICATION_CHANNELS_IN_USE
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
                    `${kind}: its copy function threw (${error instanceof Error ? error.message : String(error)}); ` +
                        'the check reads its keys by calling it with a stand-in payload, so name them without reading the payload',
                )
                continue
            }
            const named = copyPaths(kind, copy, channels)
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
 * itself calls) and every key its `appNotificationCopy` names that the channels the app delivers on resolve
 * (`copyFieldsFor` over `NOTIFICATION_CHANNELS_IN_USE`), in the COMPOSED catalog. Without them the grid shows the raw key, and the bell, the
 * email and the SMS a missing message, which no other check sees: i18n parity compares en with es, never with what the
 * notification code asks for (safeinsights/sssb#717). The keys are read by calling the copy function with a stand-in
 * payload (`standInPayload`), so the app declares nothing more. The framework's own kinds are held by the kit's tests.
 */
export const notificationCopyCheck: CheckImpl = {
    tests: {
        "every app notification kind's preferences label is in every locale": async () => {
            const catalogs = await composedCatalogs()
            expect(notificationCopyProblems(appKinds(), catalogs, { labels: true, payloadsFor: () => [] })).toEqual([])
        },
        "every key an app notification kind's copy names is in every locale": async () => {
            const catalogs = await composedCatalogs()
            expect(
                notificationCopyProblems(appKinds(), catalogs, {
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
