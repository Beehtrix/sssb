'use client'

import { Button, Card, Group, Select, Stack, Text, Title } from '@mantine/core'
import { NextIntlClientProvider, useLocale, useMessages, useTimeZone, useTranslations } from 'next-intl'
import { createContext, type ReactNode, useContext, useMemo, useState, useSyncExternalStore } from 'react'
import { BROWSER_TIME_ZONE, canonicalTimeZone, listTimeZones } from '../core/time-zone'

/**
 * The display time zone on the client (safeinsights/sssb#454; the layers are `@sssb/kit/core/time-zone`'s). SSSB's
 * screens read it with {@link useDisplayTimeZone} and format through `formatInstant`; `undefined` means no layer is
 * set, and the screen renders as it did before there was a display zone.
 */
const DisplayTimeZoneContext = createContext<string | undefined>(undefined)

/** The display zone the nearest {@link DisplayTimeZoneProvider} gives, or undefined (no layer set, or no provider). */
export function useDisplayTimeZone(): string | undefined {
    return useContext(DisplayTimeZoneContext)
}

const noSubscription = () => () => {}
const browserZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone
const noZone = () => undefined

/**
 * Gives the display zone to everything under it. `timeZone` is what the server resolved (the person's own IANA
 * setting, else the org's, else the deployment's; `@sssb/kit/server-lib/display-time-zone`'s `DisplayTimeZone` passes
 * it), or the zone the static demo's URL names. `browser` says the person chose "use my browser's zone", which
 * only the browser can resolve: the first render (the server's, and hydration) shows `timeZone`, and the browser's
 * zone replaces it once the page is live, so the server's markup and the first client render agree.
 *
 * Under `browser` it also re-provides next-intl's `locale` and `messages` with the browser's zone, so an app's own
 * `useFormatter()` follows the person too; a `formats`, `now` or `onError` given to an outer provider is not carried
 * over, and with no zone resolved next-intl keeps its outer provider's. Without `browser` next-intl's zone is the
 * request config's, which the kit resolves the same way.
 */
export function DisplayTimeZoneProvider({
    timeZone,
    browser = false,
    children,
}: {
    timeZone: string | undefined
    browser?: boolean
    children: ReactNode
}) {
    const live = useSyncExternalStore(noSubscription, browser ? browserZone : noZone, noZone)
    // The server's zone as it was resolved, not checked again against this runtime's `Intl`, which may not know it:
    // the context then agrees with the server's render, and only the formatting falls back.
    const zone = browser ? (canonicalTimeZone(live) ?? timeZone) : timeZone
    const provided = <DisplayTimeZoneContext.Provider value={zone}>{children}</DisplayTimeZoneContext.Provider>
    return browser ? <BrowserZoneIntl timeZone={zone}>{provided}</BrowserZoneIntl> : provided
}

function BrowserZoneIntl({ timeZone, children }: { timeZone: string | undefined; children: ReactNode }) {
    const locale = useLocale()
    const messages = useMessages()
    // While no zone is resolved (before the page is live, when no layer below the browser's is set), next-intl keeps
    // the zone its outer provider had, which the server rendered with.
    const outer = useTimeZone()
    const zone = timeZone ?? outer
    return (
        <NextIntlClientProvider locale={locale} messages={messages} {...(zone === undefined ? {} : { timeZone: zone })}>
            {children}
        </NextIntlClientProvider>
    )
}

/**
 * Whether a picker's value is a zone someone saved: anything but the empty choice and `browser`. Not asked of this
 * runtime's `Intl`, which may not know a zone the server's did (an older browser's `Europe/Kyiv`); the server validated
 * it before it was stored.
 */
function isSavedZone(value: string): boolean {
    return value !== TIME_ZONE_UNSET && value !== UNSET_OPTION && value !== BROWSER_TIME_ZONE
}

/** The empty choice of {@link TimeZoneSelect}: no setting of one's own, so the layer below applies. */
export const TIME_ZONE_UNSET = ''
/** The empty choice's key inside the picker, which needs a non-empty one; never a zone, since `Intl` refuses it. */
const UNSET_OPTION = 'unset'

/**
 * A searchable picker of IANA zones, for a person's own setting (`withBrowser`: the "use my browser's zone" choice
 * too) or an org's. Its value is an IANA name, `browser`, or `''` for "not set" (the next layer down applies).
 */
export function TimeZoneSelect({
    value,
    onChange,
    label,
    unsetLabel,
    withBrowser = false,
    testId,
}: {
    value: string
    onChange: (value: string) => void
    label: string
    /** The empty choice's label: what applies when nothing is set here ("Your team's zone", "The deployment's zone"). */
    unsetLabel: string
    withBrowser?: boolean
    testId?: string
}) {
    const t = useTranslations('timeZone')
    const data = useMemo(
        () => [
            { value: UNSET_OPTION, label: unsetLabel },
            ...(withBrowser ? [{ value: BROWSER_TIME_ZONE, label: t('browser') }] : []),
            // The current value is always an option: a runtime may spell a zone another way than the one that stored it
            // (`Asia/Calcutta` and `Asia/Kolkata`) or not know it at all, and a Select whose value is no option shows
            // nothing.
            ...[...new Set([...(isSavedZone(value) ? [value] : []), ...listTimeZones()])].map((zone) => ({
                value: zone,
                label: zone,
            })),
        ],
        [t, unsetLabel, withBrowser, value],
    )
    return (
        <Select
            label={label}
            data={data}
            value={value === TIME_ZONE_UNSET ? UNSET_OPTION : value}
            onChange={(next) => onChange(next === null || next === UNSET_OPTION ? TIME_ZONE_UNSET : next)}
            searchable
            allowDeselect={false}
            nothingFoundMessage={t('noMatch')}
            data-testid={testId}
        />
    )
}

/**
 * An org admin's card for the org's display zone (the org layer). The app renders it for a person who may update the
 * org (`authorize(user, user.orgSlug, 'update', { type: 'Org', orgId: user.orgSlug })`) and saves through its own route, which authorizes
 * the same way and calls `setOrgTimeZone` (`@sssb/kit/db/org-time-zone`). `onSave` rejects when the zone was not
 * saved; the card then says so and keeps the choice.
 */
export function OrgTimeZoneCard({
    initial,
    onSave,
}: {
    /** The org's zone, or null when it has none. */
    initial: string | null
    onSave: (timeZone: string | null) => Promise<void>
}) {
    const t = useTranslations('timeZone')
    const [value, setValue] = useState(initial ?? TIME_ZONE_UNSET)
    const [state, setState] = useState<'idle' | 'busy' | 'saved' | 'failed'>('idle')
    return (
        <Card withBorder padding="lg" radius="md" data-testid="org-time-zone">
            <Title order={2} size="h3" mb="xs">
                {t('orgTitle')}
            </Title>
            <Stack gap="sm">
                <Text c="gray.7" size="sm">
                    {t('orgHint')}
                </Text>
                <TimeZoneSelect
                    value={value}
                    onChange={(next) => {
                        setValue(next)
                        setState('idle')
                    }}
                    label={t('orgLabel')}
                    unsetLabel={t('orgUnset')}
                    testId="org-time-zone-select"
                />
                <Group>
                    <Button
                        loading={state === 'busy'}
                        data-testid="org-time-zone-save"
                        onClick={() => {
                            setState('busy')
                            onSave(value === TIME_ZONE_UNSET ? null : value).then(
                                () => setState('saved'),
                                () => setState('failed'),
                            )
                        }}
                    >
                        {t('save')}
                    </Button>
                </Group>
                {state === 'failed' ? (
                    <Text c="red.8" size="sm" role="alert" data-testid="org-time-zone-error">
                        {t('saveError')}
                    </Text>
                ) : null}
                {state === 'saved' ? (
                    <Text c="green" size="sm" data-testid="org-time-zone-saved">
                        {t('saved')}
                    </Text>
                ) : null}
            </Stack>
        </Card>
    )
}
