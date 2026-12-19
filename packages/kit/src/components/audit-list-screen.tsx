'use client'

import {
    Anchor,
    Badge,
    Button,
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
import { type FormEvent, useEffect, useRef, useState } from 'react'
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
    /** The people the actor filter offers; an empty list hides the filter (unless one is already chosen). */
    actors: ReadonlyArray<{ id: string; label: string }>
    hasMore: boolean
    loading?: boolean
    /** The server refused or could not be reached: said above the rows, which are kept. */
    failed?: boolean
    onLoadMore: () => Promise<void>
    onQueryChange: (query: AuditListQuery) => void
}

/**
 * A team's activity (safeinsights/sssb#473): the audit rows a server loaded with `loadAuditPage`, with the filters
 * and "Show more". Router-agnostic and fetch-free: the app's glue holds the filters in the URL, fetches, and hands
 * back new props. It shows a row's actor, verb and which, its time in the display zone, a badge saying how the actor
 * came when it was not a browser session (an API token, a service key, an email), and the line and link an app's
 * detail hook gave. It never sees an actor's id: ids reach it only as the actor filter's options.
 *
 * The filters apply together, when the form is submitted, so changing one control never moves the reader.
 */
export function AuditListScreen({
    rows,
    query,
    groups,
    actors,
    hasMore,
    loading = false,
    failed = false,
    onLoadMore,
    onQueryChange,
    headingId,
    ...layout
}: AuditListScreenProps) {
    const t = useTranslations('auditList')
    const parts = useScreenParts(layout)
    const [loadingMore, setLoadingMore] = useState(false)
    const filtered = auditListQueryString(query) !== ''
    const status = useRef<HTMLDivElement>(null)
    // Set when "Show more" is pressed, and read once its page has landed: after the last page the button goes, and
    // focus moves to the status line. A filter action forgets it, so focus never leaves a control the person used.
    const askedForMore = useRef(false)
    useEffect(() => {
        if (loadingMore || !askedForMore.current) return
        askedForMore.current = false
        if (!hasMore) status.current?.focus()
    }, [loadingMore, hasMore])

    return (
        <ScreenRoot parts={parts} size="lg">
            <Stack gap="lg">
                {headingId === undefined ? (
                    <Title order={1} {...parts.part('heading')}>
                        {t('title')}
                    </Title>
                ) : null}
                <Filters
                    parts={parts}
                    query={query}
                    groups={groups}
                    actors={actors}
                    onQueryChange={(next) => {
                        askedForMore.current = false
                        onQueryChange(next)
                    }}
                />
                {failed ? (
                    <Text role="alert" c="red.8" size="sm" data-testid="audit-list-error">
                        {t('failed')}
                    </Text>
                ) : null}
                <Rows rows={rows} parts={parts} />
                {/* Always there, so a screen reader hears what changes inside it. */}
                <div role="status" tabIndex={-1} ref={status} data-testid="audit-list-status">
                    <Text size="sm" c="gray.7">
                        {loading || loadingMore ? (
                            <span data-testid="audit-list-loading">{t('loading')}</span>
                        ) : failed ? null : rows.length === 0 ? (
                            <span data-testid="audit-list-empty">{filtered ? t('emptyFiltered') : t('empty')}</span>
                        ) : (
                            t('shown', { count: rows.length })
                        )}
                    </Text>
                </div>
                {hasMore ? (
                    <Button
                        variant="light"
                        data-testid="audit-list-load-more"
                        {...parts.button('secondary')}
                        // Not `disabled`, which would drop the focus of whoever pressed it.
                        aria-disabled={loadingMore}
                        onClick={() => {
                            if (loadingMore) return
                            askedForMore.current = true
                            setLoadingMore(true)
                            void onLoadMore().finally(() => setLoadingMore(false))
                        }}
                    >
                        {t('loadMore')}
                    </Button>
                ) : null}
            </Stack>
        </ScreenRoot>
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

    const field = (name: keyof AuditListQuery, value: string) =>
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
