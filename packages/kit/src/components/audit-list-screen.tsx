'use client'

import {
    Anchor,
    Badge,
    Button,
    Checkbox,
    Group,
    NativeSelect,
    Stack,
    Table,
    Text,
    TextInput,
    Title,
    VisuallyHidden,
} from '@mantine/core'
import { useLocale, useTranslations } from 'next-intl'
import { type FormEvent, type ReactNode, useState } from 'react'
import { auditActionLabel, type AuditTranslator } from '../core/audit'
import {
    type AuditGroup,
    type AuditListItem,
    type AuditListQuery,
    auditCredentialLabelKey,
    auditGroupLabelKey,
    auditListQueryString,
    auditWireActorLabel,
} from '../core/audit-list'
import { formatInstant } from '../core/time-zone'
import { ScreenRoot, useScreenParts, type ScreenLayoutProps, type ScreenParts } from './parts'
import { useDisplayTimeZone } from './time-zone'

/** The earliest and latest day a day filter takes (`parseAuditListQuery` refuses the rest). */
const FIRST_DAY = '1970-01-01'
const LAST_DAY = '9998-12-31'

/** `AuditListScreen`'s props: its own, and the layout keys (`ScreenLayout`) with `headingId`. */
export interface AuditListScreenProps extends ScreenLayoutProps {
    rows: readonly AuditListItem[]
    query: AuditListQuery
    groups: ReadonlyArray<Pick<AuditGroup, 'id' | 'owner'>>
    /**
     * The actors the "Who" filter offers (people, then SSSB's writers); an empty list hides the filter (unless one is
     * already chosen).
     */
    actors: ReadonlyArray<{ id: string; label: string }>
    /** Whether a page comes before this one: Previous is offered. */
    hasPrevious: boolean
    /** Whether a page comes after this one: Next is offered. */
    hasNext: boolean
    loading?: boolean
    /** The server refused or could not be reached: said above the rows, which are kept. */
    failed?: boolean
    /** Go to the page before: the glue moves its URL to it (a new history entry), and hands back its rows. */
    onPrevious: () => void
    /** Go to the page after, as `onPrevious`. */
    onNext: () => void
    /** New filters, which start a walk from the first page: the glue replaces its URL with them. */
    onQueryChange: (query: AuditListQuery) => void
}

/**
 * A team's activity (safeinsights/sssb#473): the audit rows a server loaded with `loadAuditPage`, with the filters
 * and Previous and Next. Router-agnostic and fetch-free: the app's glue holds the filters and the page in the URL
 * (`auditListQueryString` with an `AuditListPosition`, `@sssb/kit/core/audit-list`), so a reload, Back and a shared
 * link land on the same page; it fetches, and hands back new props. It shows a row's actor, verb and which, its time
 * in the display zone, a badge saying how the actor came when it was not a browser session (an API token, a service
 * key, an email), and the line and link an app's detail hook gave. It never sees a person's id: ids reach it only as
 * the actor filter's options.
 *
 * The filters apply together, when the form is submitted, so changing one control never moves the reader. Previous
 * and Next stay where they are while either applies, the one that does not marked unavailable, so the focus of
 * whoever pressed one stays on it from page to page.
 */
export function AuditListScreen({
    rows,
    query,
    groups,
    actors,
    hasPrevious,
    hasNext,
    loading = false,
    failed = false,
    onPrevious,
    onNext,
    onQueryChange,
    headingId,
    ...layout
}: AuditListScreenProps) {
    const t = useTranslations('auditList')
    const parts = useScreenParts(layout)
    const filters = auditListQueryString(query)
    const filtered = filters !== ''
    // Shown once these filters have a page to move to, and kept while one loads, so the button pressed keeps the focus;
    // new filters start again.
    const [pagedFor, setPagedFor] = useState<string | null>(null)
    if ((hasPrevious || hasNext) && pagedFor !== filters) setPagedFor(filters)
    const pager = hasPrevious || hasNext || pagedFor === filters

    return (
        <ScreenRoot parts={parts} size="lg">
            <Stack gap="lg">
                {headingId === undefined ? (
                    <Title order={1} {...parts.part('heading')}>
                        {t('title')}
                    </Title>
                ) : null}
                <Filters parts={parts} query={query} groups={groups} actors={actors} onQueryChange={onQueryChange} />
                {failed ? (
                    <Text role="alert" c="red.8" size="sm" data-testid="audit-list-error">
                        {t('failed')}
                    </Text>
                ) : null}
                <Rows rows={rows} parts={parts} />
                {/* Always there, so a screen reader hears what changes inside it. */}
                <div role="status" data-testid="audit-list-status">
                    <Text size="sm" c="gray.7">
                        {loading ? (
                            <span data-testid="audit-list-loading">{t('loading')}</span>
                        ) : failed ? null : rows.length === 0 ? (
                            <span data-testid="audit-list-empty">{filtered ? t('emptyFiltered') : t('empty')}</span>
                        ) : (
                            t('shown', { count: rows.length })
                        )}
                    </Text>
                </div>
                {pager ? (
                    <nav aria-label={t('pages')} data-testid="audit-list-pager">
                        <Group gap="sm">
                            <PageButton
                                parts={parts}
                                testId="audit-list-previous"
                                available={hasPrevious && !loading}
                                onPress={onPrevious}
                            >
                                {t('previous')}
                            </PageButton>
                            <PageButton
                                parts={parts}
                                testId="audit-list-next"
                                available={hasNext && !loading}
                                onPress={onNext}
                            >
                                {t('next')}
                            </PageButton>
                        </Group>
                    </nav>
                ) : null}
            </Stack>
        </ScreenRoot>
    )
}

/**
 * Previous or Next: marked unavailable rather than `disabled`, which would drop the focus of whoever pressed it, and
 * pressing it then does nothing.
 */
function PageButton({
    parts,
    testId,
    available,
    onPress,
    children,
}: {
    parts: ScreenParts
    testId: string
    available: boolean
    onPress: () => void
    children: ReactNode
}) {
    return (
        <Button
            variant="light"
            data-testid={testId}
            {...parts.button('secondary')}
            aria-disabled={!available}
            {...(available ? {} : { 'data-disabled': true })}
            onClick={() => {
                if (available) onPress()
            }}
        >
            {children}
        </Button>
    )
}

function Filters({
    parts,
    query,
    groups,
    actors,
    onQueryChange,
}: {
    parts: ScreenParts
    query: AuditListQuery
    groups: ReadonlyArray<Pick<AuditGroup, 'id' | 'owner'>>
    actors: ReadonlyArray<{ id: string; label: string }>
    onQueryChange: (query: AuditListQuery) => void
}) {
    const t = useTranslations('auditList')
    // Group labels live in the framework's catalog (SSSB's) or the app's (`auditGroups`): read by their full key.
    const tRoot = useTranslations() as unknown as (key: string) => string
    const [draft, setDraft] = useState<AuditListQuery>(query)
    const [tooShort, setTooShort] = useState(false)
    // A new query (the URL's) resets what was typed to it, in place, so the control that was used keeps its focus.
    const queryString = auditListQueryString(query)
    const [seen, setSeen] = useState(queryString)
    if (seen !== queryString) {
        setSeen(queryString)
        setDraft(query)
        setTooShort(false)
    }

    const field = (name: Exclude<keyof AuditListQuery, 'failed'>, value: string) =>
        setDraft((previous) => ({ ...previous, [name]: value }))

    function submit(event: FormEvent) {
        event.preventDefault()
        const next: AuditListQuery = {}
        for (const name of ['group', 'actor', 'from', 'to'] as const) if (draft[name]) next[name] = draft[name]
        // A pasted tab or other control character is a space: the URL's parser refuses it, at the cost of every filter.
        const q = draft.q?.replace(/\p{Cc}+/gu, ' ').trim()
        // The URL's parser counts characters after trimming: a term it would refuse must not cost the other filters.
        if (q && Array.from(q).length < 2) return setTooShort(true)
        setTooShort(false)
        if (q) next.q = q
        if (draft.failed === true) next.failed = true
        onQueryChange(next)
    }

    // A person already chosen (from the URL) who is not among those offered stays selectable.
    const people =
        query.actor && !actors.some((each) => each.id === query.actor)
            ? [...actors, { id: query.actor, label: t('selectedActor') }]
            : actors

    return (
        <form onSubmit={submit} aria-label={t('filtersLabel')} data-testid="audit-list-filters">
            <Group align="flex-end" gap="sm">
                <NativeSelect
                    label={t('group')}
                    data-testid="audit-list-group"
                    value={draft.group ?? ''}
                    onChange={(event) => field('group', event.currentTarget.value)}
                    data={[
                        { value: '', label: t('allGroups') },
                        ...groups.map((group) => ({ value: group.id, label: tRoot(auditGroupLabelKey(group)) })),
                        // A group the URL names before the list of groups arrives stays shown as chosen.
                        ...(query.group && !groups.some((each) => each.id === query.group)
                            ? [{ value: query.group, label: t('selectedGroup') }]
                            : []),
                    ]}
                />
                {people.length > 0 ? (
                    <NativeSelect
                        label={t('actorLabel')}
                        data-testid="audit-list-actor"
                        value={draft.actor ?? ''}
                        onChange={(event) => field('actor', event.currentTarget.value)}
                        data={[
                            { value: '', label: t('anyone') },
                            ...people.map((person) => ({ value: person.id, label: person.label })),
                        ]}
                    />
                ) : null}
                <TextInput
                    type="date"
                    label={t('from')}
                    data-testid="audit-list-from"
                    min={FIRST_DAY}
                    max={draft.to || LAST_DAY}
                    value={draft.from ?? ''}
                    onChange={(event) => field('from', event.currentTarget.value)}
                />
                <TextInput
                    type="date"
                    label={t('to')}
                    data-testid="audit-list-to"
                    min={draft.from || FIRST_DAY}
                    max={LAST_DAY}
                    value={draft.to ?? ''}
                    onChange={(event) => field('to', event.currentTarget.value)}
                />
                <TextInput
                    type="search"
                    label={t('search')}
                    data-testid="audit-list-search"
                    error={tooShort ? t('searchTooShort') : undefined}
                    maxLength={100}
                    value={draft.q ?? ''}
                    onChange={(event) => field('q', event.currentTarget.value)}
                />
                {/* Failed sign-ins are left out unless asked for: a refused token a script keeps sending would crowd the list. */}
                <Checkbox
                    label={t('showFailed')}
                    data-testid="audit-list-failed"
                    checked={draft.failed === true}
                    onChange={(event) => {
                        const checked = event.currentTarget.checked
                        setDraft((previous) => ({ ...previous, failed: checked }))
                    }}
                />
                <Button type="submit" data-testid="audit-list-apply" {...parts.button('primary')}>
                    {t('apply')}
                </Button>
                {/* Always there: a button that vanishes when pressed would take the focus with it. */}
                <Button
                    type="button"
                    variant="subtle"
                    color="gray"
                    data-testid="audit-list-clear"
                    {...parts.button('secondary')}
                    onClick={() => {
                        // What was typed and not applied goes too, even when the applied query is already empty.
                        setDraft({})
                        setTooShort(false)
                        onQueryChange({})
                    }}
                >
                    {t('clear')}
                </Button>
            </Group>
        </form>
    )
}

function Rows({ rows, parts }: { rows: readonly AuditListItem[]; parts: ScreenParts }) {
    const t = useTranslations('auditList')
    const locale = useLocale()
    const timeZone = useDisplayTimeZone()
    const tRoot = useTranslations() as unknown as AuditTranslator
    const line = tRoot as unknown as (key: string, values: Record<string, string>) => string
    if (rows.length === 0) return null
    return (
        <Table.ScrollContainer minWidth={420}>
            <Table data-testid="audit-list-table" verticalSpacing="sm" {...parts.part('table')}>
                <VisuallyHidden component="caption">{t('title')}</VisuallyHidden>
                <Table.Thead>
                    <Table.Tr>
                        <Table.Th>{t('columnWhen')}</Table.Th>
                        <Table.Th>{t('columnWhat')}</Table.Th>
                    </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                    {rows.map((row) => {
                        const who = auditWireActorLabel(tRoot, row.actor)
                        const what = auditActionLabel(tRoot, { action: row.action })
                        const sentence =
                            row.which === null
                                ? line('auditTrail.line', { who, what })
                                : line('auditTrail.lineWhich', { who, what, which: row.which })
                        // How the actor came, when it was not a browser session: worded by SSSB, never the kind itself.
                        const credential = auditCredentialLabelKey(row.credentialKind)
                        return (
                            <Table.Tr key={row.id} data-testid="audit-list-row" data-action={row.action}>
                                <Table.Td>
                                    <time dateTime={row.at}>
                                        {formatInstant(row.at, { locale, style: 'dateTime', timeZone })}
                                    </time>
                                </Table.Td>
                                <Table.Td>
                                    <Text size="sm">
                                        {sentence}
                                        {credential === null ? null : (
                                            <>
                                                {' '}
                                                <Badge
                                                    component="span"
                                                    size="sm"
                                                    variant="light"
                                                    color="gray"
                                                    tt="none"
                                                    data-testid="audit-list-credential"
                                                >
                                                    {line(credential, {})}
                                                </Badge>
                                            </>
                                        )}
                                    </Text>
                                    {row.href ? (
                                        <Anchor href={row.href} size="sm" data-testid="audit-list-link">
                                            {row.detail ?? t('open')}
                                        </Anchor>
                                    ) : row.detail ? (
                                        <Text size="sm" c="gray.7" data-testid="audit-list-detail">
                                            {row.detail}
                                        </Text>
                                    ) : null}
                                </Table.Td>
                            </Table.Tr>
                        )
                    })}
                </Table.Tbody>
            </Table>
        </Table.ScrollContainer>
    )
}
