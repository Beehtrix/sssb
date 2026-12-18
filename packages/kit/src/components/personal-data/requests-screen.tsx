'use client'

import { Button, Card, Group, List, Select, Stack, Table, Text, TextInput, Title } from '@mantine/core'
import { useLocale, useTranslations } from 'next-intl'
import { useState } from 'react'
import {
    type PersonalDataAcceptanceHit,
    PERSONAL_DATA_NO_ACCOUNT_REASONS,
    type PersonalDataNoAccountReason,
    type PersonalDataOperatorRow,
    type PersonalDataPauseReason,
    type PersonalDataPersonFound,
} from '../../core/personal-data-view'
import { ScreenRoot, useScreenParts, type ScreenLayoutProps, type ScreenParts } from '../parts'
import { formatDay, noAccountReasonOptions, pauseReasonOptions } from './shared'
import { useDisplayTimeZone } from '../time-zone'

/** `PersonalDataRequestsScreen`'s props: its own, and the layout keys (`ScreenLayout`) with `headingId`. */
export interface PersonalDataRequestsScreenProps extends ScreenLayoutProps {
    requests: readonly PersonalDataOperatorRow[]
    found: PersonalDataPersonFound | null | 'not-found'
    acceptanceHits: readonly PersonalDataAcceptanceHit[] | null
    onFind: (email: string) => Promise<void>
    onApprove: (requestId: string) => Promise<void>
    onPause: (requestId: string, reason: PersonalDataPauseReason) => Promise<void>
    onResume: (requestId: string) => Promise<void>
    onCancel: (requestId: string) => Promise<void>
    onRequestExportFor: (userId: string) => Promise<void>
    onRequestEraseFor: (userId: string) => Promise<void>
    /**
     * Erases what an address holds for a person the identity provider does not hold (safeinsights/sssb#400): offered
     * when a search finds nobody, with a reason, behind a confirmation. Left out, the screen offers nothing there.
     */
    onRequestEraseWithoutAccount?: ((email: string, reason: PersonalDataNoAccountReason) => Promise<void>) | undefined
    onFindAcceptances: (email: string) => Promise<void>
}

/**
 * The operators' screen for personal-data requests: find a person and start a copy or an erasure for them, work
 * the open requests (approve, pause with a reason, resume, cancel), and find the agreement acceptances kept under
 * an erased person's pseudonym. Router-agnostic: the glue owns the calls and hands back new props. It never offers a
 * download: an operator starts a copy for the person, who downloads it themselves. A callback that rejects means
 * the server refused; the screen says so and keeps what it holds.
 */
export function PersonalDataRequestsScreen({
    requests,
    found,
    acceptanceHits,
    onFind,
    onApprove,
    onPause,
    onResume,
    onCancel,
    onRequestExportFor,
    onRequestEraseFor,
    onRequestEraseWithoutAccount,
    onFindAcceptances,
    headingId,
    ...layout
}: PersonalDataRequestsScreenProps) {
    const parts = useScreenParts(layout)
    const t = useTranslations('personalDataRequests')
    const [busy, setBusy] = useState(false)
    const [failed, setFailed] = useState(false)

    /** Run a callback: one at a time, the error cleared when it starts and set when the server refuses. */
    async function run(action: () => Promise<void>, onDone?: () => void) {
        setBusy(true)
        setFailed(false)
        try {
            await action()
            onDone?.()
        } catch {
            setFailed(true)
        } finally {
            setBusy(false)
        }
    }

    return (
        <ScreenRoot parts={parts} size="lg">
            <Stack gap="lg">
                {headingId === undefined ? (
                    <Title order={1} {...parts.part('heading')}>
                        {t('title')}
                    </Title>
                ) : null}
                {failed ? (
                    <Text role="alert" c="red.8" size="sm" data-testid="personal-data-error">
                        {t('error')}
                    </Text>
                ) : null}
                <FindPerson
                    parts={parts}
                    found={found}
                    busy={busy}
                    run={run}
                    onFind={onFind}
                    onRequestExportFor={onRequestExportFor}
                    onRequestEraseFor={onRequestEraseFor}
                    onRequestEraseWithoutAccount={onRequestEraseWithoutAccount}
                />
                <OpenRequests
                    parts={parts}
                    requests={requests}
                    busy={busy}
                    run={run}
                    onApprove={onApprove}
                    onPause={onPause}
                    onResume={onResume}
                    onCancel={onCancel}
                />
                <Acceptances
                    parts={parts}
                    hits={acceptanceHits}
                    busy={busy}
                    run={run}
                    onFindAcceptances={onFindAcceptances}
                />
            </Stack>
        </ScreenRoot>
    )
}

type Run = (action: () => Promise<void>, onDone?: () => void) => Promise<void>

function FindPerson({
    parts,
    found,
    busy,
    run,
    onFind,
    onRequestExportFor,
    onRequestEraseFor,
    onRequestEraseWithoutAccount,
}: {
    parts: ScreenParts
    found: PersonalDataPersonFound | null | 'not-found'
    busy: boolean
    run: Run
    onFind: (email: string) => Promise<void>
    onRequestExportFor: (userId: string) => Promise<void>
    onRequestEraseFor: (userId: string) => Promise<void>
    onRequestEraseWithoutAccount?: ((email: string, reason: PersonalDataNoAccountReason) => Promise<void>) | undefined
}) {
    const t = useTranslations('personalDataRequests')
    const [email, setEmail] = useState('')
    // The address the last search was for: what an erasure without an account erases, whatever the field says since.
    const [searched, setSearched] = useState('')
    const [confirmingErase, setConfirmingErase] = useState(false)
    const [noAccountReason, setNoAccountReason] = useState<PersonalDataNoAccountReason | null>(null)
    const [confirmingNoAccount, setConfirmingNoAccount] = useState(false)

    return (
        <Card {...parts.card()} data-testid="personal-data-find">
            <Title order={2} size="h3" mb="md">
                {t('findHeading')}
            </Title>
            <form
                onSubmit={(event) => {
                    event.preventDefault()
                    const address = email.trim()
                    // Until this search answers, no earlier one's address is offered for erasure.
                    setSearched('')
                    setNoAccountReason(null)
                    setConfirmingNoAccount(false)
                    void run(
                        () => onFind(address),
                        () => {
                            setConfirmingErase(false)
                            setSearched(address)
                        },
                    )
                }}
            >
                <Group align="flex-end">
                    <TextInput
                        label={t('findLabel')}
                        type="email"
                        value={email}
                        onChange={(event) => setEmail(event.currentTarget.value)}
                        data-testid="personal-data-find-input"
                        style={{ flex: 1 }}
                    />
                    <Button
                        type="submit"
                        disabled={busy || email.trim() === ''}
                        data-testid="personal-data-find-submit"
                        {...parts.button('primary')}
                    >
                        {t('findSubmit')}
                    </Button>
                </Group>
            </form>
            {found === 'not-found' ? (
                <Text mt="md" size="sm" data-testid="personal-data-find-none">
                    {t('findNotFound')}
                </Text>
            ) : null}
            {found === 'not-found' && onRequestEraseWithoutAccount && searched !== '' ? (
                <Stack gap="xs" mt="xs" data-testid="personal-data-find-no-account">
                    <Text size="sm" c="gray.7">
                        {t('findNoAccountHint')}
                    </Text>
                    <Group align="flex-end">
                        <Select
                            label={t('findNoAccountReasonLabel')}
                            placeholder={t('findNoAccountReasonPlaceholder')}
                            data={noAccountReasonOptions(t)}
                            value={noAccountReason}
                            onChange={(value) => {
                                setNoAccountReason(
                                    (PERSONAL_DATA_NO_ACCOUNT_REASONS as readonly string[]).includes(value ?? '')
                                        ? (value as PersonalDataNoAccountReason)
                                        : null,
                                )
                                setConfirmingNoAccount(false)
                            }}
                            comboboxProps={{ withinPortal: false }}
                            data-testid="personal-data-find-no-account-reason"
                        />
                        {confirmingNoAccount && noAccountReason !== null ? (
                            <>
                                <Button
                                    color="red"
                                    disabled={busy}
                                    data-testid="personal-data-find-no-account-confirm"
                                    {...parts.button('danger')}
                                    onClick={() =>
                                        void run(
                                            () => onRequestEraseWithoutAccount(searched, noAccountReason),
                                            () => setConfirmingNoAccount(false),
                                        )
                                    }
                                >
                                    {t('findNoAccountEraseConfirm')}
                                </Button>
                                <Button
                                    variant="subtle"
                                    color="gray"
                                    disabled={busy}
                                    data-testid="personal-data-find-no-account-dismiss"
                                    {...parts.button('secondary')}
                                    onClick={() => setConfirmingNoAccount(false)}
                                >
                                    {t('findEraseDismiss')}
                                </Button>
                            </>
                        ) : (
                            <Button
                                variant="outline"
                                color="red"
                                disabled={busy || noAccountReason === null}
                                data-testid="personal-data-find-no-account-erase"
                                {...parts.button('danger')}
                                onClick={() => setConfirmingNoAccount(true)}
                            >
                                {t('findNoAccountErase', { email: searched })}
                            </Button>
                        )}
                    </Group>
                </Stack>
            ) : null}
            {found !== null && found !== 'not-found' ? (
                <Stack gap="xs" mt="md" data-testid="personal-data-find-result">
                    <Text fw={600}>{found.name ?? t('findNoName')}</Text>
                    <Text size="sm">{found.emails.join(', ')}</Text>
                    <Group>
                        <Button
                            variant="light"
                            disabled={busy || found.openExport}
                            data-testid="personal-data-find-export"
                            {...parts.button('secondary')}
                            onClick={() => void run(() => onRequestExportFor(found.userId))}
                        >
                            {t('findExport')}
                        </Button>
                        {confirmingErase && !found.openErase ? (
                            <>
                                <Button
                                    color="red"
                                    disabled={busy}
                                    data-testid="personal-data-find-erase-confirm"
                                    {...parts.button('danger')}
                                    onClick={() =>
                                        void run(
                                            () => onRequestEraseFor(found.userId),
                                            () => setConfirmingErase(false),
                                        )
                                    }
                                >
                                    {t('findEraseConfirm')}
                                </Button>
                                <Button
                                    variant="subtle"
                                    color="gray"
                                    disabled={busy}
                                    data-testid="personal-data-find-erase-dismiss"
                                    {...parts.button('secondary')}
                                    onClick={() => setConfirmingErase(false)}
                                >
                                    {t('findEraseDismiss')}
                                </Button>
                            </>
                        ) : (
                            <Button
                                variant="outline"
                                color="red"
                                disabled={busy || found.openErase}
                                data-testid="personal-data-find-erase"
                                {...parts.button('danger')}
                                onClick={() => setConfirmingErase(true)}
                            >
                                {t('findErase')}
                            </Button>
                        )}
                    </Group>
                    {found.openExport || found.openErase ? (
                        <Text size="xs" c="gray.7">
                            {found.openExport ? t('findOpenExport') : ''} {found.openErase ? t('findOpenErase') : ''}
                        </Text>
                    ) : null}
                </Stack>
            ) : null}
        </Card>
    )
}

function OpenRequests({
    parts,
    requests,
    busy,
    run,
    onApprove,
    onPause,
    onResume,
    onCancel,
}: {
    parts: ScreenParts
    requests: readonly PersonalDataOperatorRow[]
    busy: boolean
    run: Run
    onApprove: (requestId: string) => Promise<void>
    onPause: (requestId: string, reason: PersonalDataPauseReason) => Promise<void>
    onResume: (requestId: string) => Promise<void>
    onCancel: (requestId: string) => Promise<void>
}) {
    const t = useTranslations('personalDataRequests')
    const locale = useLocale()
    const timeZone = useDisplayTimeZone()
    const [pausing, setPausing] = useState<string | null>(null)
    const [reason, setReason] = useState<PersonalDataPauseReason | null>(null)

    const stateLabel = (state: string) => (t.has(`states.${state}`) ? t(`states.${state}`) : state)
    const reasonLabel = (code: string | null) =>
        code === null ? t('blank') : t.has(`pauseReasons.${code}`) ? t(`pauseReasons.${code}`) : code

    return (
        <Card {...parts.card()} data-testid="personal-data-requests">
            <Title order={2} size="h3" mb="md">
                {t('requestsHeading')}
            </Title>
            {requests.length === 0 ? (
                <Text size="sm" c="gray.7" data-testid="personal-data-requests-empty">
                    {t('requestsEmpty')}
                </Text>
            ) : (
                <Table.ScrollContainer minWidth={720}>
                    <Table {...parts.part('table')}>
                        <Table.Thead>
                            <Table.Tr>
                                <Table.Th>{t('colKind')}</Table.Th>
                                <Table.Th>{t('colPerson')}</Table.Th>
                                <Table.Th>{t('colState')}</Table.Th>
                                <Table.Th>{t('colHold')}</Table.Th>
                                <Table.Th>{t('colReason')}</Table.Th>
                                <Table.Th>{t('colActions')}</Table.Th>
                            </Table.Tr>
                        </Table.Thead>
                        <Table.Tbody>
                            {requests.map((row) => (
                                <Table.Tr
                                    key={row.requestId}
                                    data-testid="personal-data-request-row"
                                    data-request-id={row.requestId}
                                    data-state={row.state}
                                >
                                    <Table.Td>{t(`kind.${row.kind}`)}</Table.Td>
                                    <Table.Td>{row.email ?? t('blank')}</Table.Td>
                                    <Table.Td>{stateLabel(row.state)}</Table.Td>
                                    <Table.Td>
                                        {row.holdUntil === null
                                            ? t('blank')
                                            : formatDay(row.holdUntil, locale, timeZone)}
                                    </Table.Td>
                                    <Table.Td>{reasonLabel(row.pauseReason)}</Table.Td>
                                    <Table.Td>
                                        {pausing === row.requestId ? (
                                            <Group gap="xs" wrap="nowrap" align="flex-end">
                                                <Select
                                                    aria-label={t('pauseReasonLabel')}
                                                    placeholder={t('pauseReasonPlaceholder')}
                                                    data={pauseReasonOptions(t)}
                                                    value={reason}
                                                    onChange={(value) =>
                                                        setReason(value as PersonalDataPauseReason | null)
                                                    }
                                                    allowDeselect={false}
                                                    comboboxProps={{ withinPortal: false }}
                                                    data-testid="personal-data-pause-reason"
                                                    w={200}
                                                />
                                                <Button
                                                    size="xs"
                                                    disabled={busy || reason === null}
                                                    data-testid="personal-data-pause-confirm"
                                                    {...parts.button('primary')}
                                                    onClick={() => {
                                                        if (reason === null) return
                                                        void run(
                                                            () => onPause(row.requestId, reason),
                                                            () => {
                                                                setPausing(null)
                                                                setReason(null)
                                                            },
                                                        )
                                                    }}
                                                >
                                                    {t('pauseConfirm')}
                                                </Button>
                                                <Button
                                                    size="xs"
                                                    variant="subtle"
                                                    color="gray"
                                                    disabled={busy}
                                                    data-testid="personal-data-pause-dismiss"
                                                    {...parts.button('secondary')}
                                                    onClick={() => {
                                                        setPausing(null)
                                                        setReason(null)
                                                    }}
                                                >
                                                    {t('pauseDismiss')}
                                                </Button>
                                            </Group>
                                        ) : (
                                            <Group gap="xs">
                                                {row.actions.map((action) => (
                                                    <Button
                                                        key={action}
                                                        size="xs"
                                                        variant={action === 'cancel' ? 'outline' : 'light'}
                                                        {...(action === 'cancel' ? { color: 'red' } : {})}
                                                        disabled={busy}
                                                        data-testid={`personal-data-${action}`}
                                                        {...parts.button(action === 'cancel' ? 'danger' : 'secondary')}
                                                        onClick={() => {
                                                            if (action === 'pause') {
                                                                setPausing(row.requestId)
                                                                setReason(null)
                                                            } else if (action === 'approve') {
                                                                void run(() => onApprove(row.requestId))
                                                            } else if (action === 'resume') {
                                                                void run(() => onResume(row.requestId))
                                                            } else {
                                                                void run(() => onCancel(row.requestId))
                                                            }
                                                        }}
                                                    >
                                                        {t(`action.${action}`)}
                                                    </Button>
                                                ))}
                                            </Group>
                                        )}
                                    </Table.Td>
                                </Table.Tr>
                            ))}
                        </Table.Tbody>
                    </Table>
                </Table.ScrollContainer>
            )}
        </Card>
    )
}

function Acceptances({
    parts,
    hits,
    busy,
    run,
    onFindAcceptances,
}: {
    parts: ScreenParts
    hits: readonly PersonalDataAcceptanceHit[] | null
    busy: boolean
    run: Run
    onFindAcceptances: (email: string) => Promise<void>
}) {
    const t = useTranslations('personalDataRequests')
    const locale = useLocale()
    const timeZone = useDisplayTimeZone()
    const [email, setEmail] = useState('')

    return (
        <Card {...parts.card()} data-testid="personal-data-acceptances">
            <Title order={2} size="h3" mb="xs">
                {t('acceptancesHeading')}
            </Title>
            <Text size="sm" c="gray.7" mb="md">
                {t('acceptancesHint')}
            </Text>
            <form
                onSubmit={(event) => {
                    event.preventDefault()
                    void run(() => onFindAcceptances(email.trim()))
                }}
            >
                <Group align="flex-end">
                    <TextInput
                        label={t('acceptanceLabel')}
                        type="email"
                        value={email}
                        onChange={(event) => setEmail(event.currentTarget.value)}
                        data-testid="personal-data-acceptance-input"
                        style={{ flex: 1 }}
                    />
                    <Button
                        type="submit"
                        disabled={busy || email.trim() === ''}
                        data-testid="personal-data-acceptance-submit"
                        {...parts.button('primary')}
                    >
                        {t('acceptanceSubmit')}
                    </Button>
                </Group>
            </form>
            {hits !== null && hits.length === 0 ? (
                <Text mt="md" size="sm" data-testid="personal-data-acceptance-none">
                    {t('acceptanceEmpty')}
                </Text>
            ) : null}
            {hits !== null && hits.length > 0 ? (
                <Stack gap="sm" mt="md">
                    {hits.map((hit) => (
                        <div key={hit.pseudonym} data-testid="personal-data-acceptance-hit">
                            <Text fw={600} size="sm">
                                {t('acceptancePseudonym', { pseudonym: hit.pseudonym })}
                            </Text>
                            <List size="sm" spacing={2}>
                                {hit.acceptances.map((a) => (
                                    <List.Item key={`${a.agreementId}:${a.version}`}>
                                        {t('acceptanceLine', {
                                            agreementId: a.agreementId,
                                            version: a.version,
                                            acceptedAt: formatDay(a.acceptedAt, locale, timeZone),
                                        })}
                                    </List.Item>
                                ))}
                            </List>
                        </div>
                    ))}
                </Stack>
            ) : null}
        </Card>
    )
}
