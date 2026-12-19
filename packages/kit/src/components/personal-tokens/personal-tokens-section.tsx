'use client'

import {
    Alert,
    Button,
    Card,
    Code,
    CopyButton,
    Group,
    Select,
    Stack,
    Table,
    Text,
    TextInput,
    Title,
    VisuallyHidden,
} from '@mantine/core'
import { useLocale, useTranslations } from 'next-intl'
import { useState } from 'react'
import type { PersonalTokenRow } from '../../db/personal-tokens'
import { formatInstant } from '../../core/time-zone'
import { useDisplayTimeZone } from '../time-zone'

const LABEL_MAX = 100
const EXPIRY_CHOICES = ['30', '90', '365', 'never'] as const
const KNOWN_ERRORS = ['invalid-label', 'invalid-expiry', 'too-many', 'erasing'] as const

/**
 * The "Personal API tokens" section of the profile: make a token, see it once, list yours and revoke them.
 * Router-agnostic (no fetch, no navigation): the glue owns the requests (and the step-up) and hands the list back as
 * `tokens`. The token's text lives only in this component's state, until the person dismisses it; it is in no list.
 * A callback that rejects means the server refused: an Error whose message is a code the server answers shows that
 * reason, anything else a generic one.
 */
export function PersonalTokensSection({
    tokens,
    onMint,
    onRevoke,
    header = 'x-sssb-token',
    nowMs,
}: {
    tokens: readonly PersonalTokenRow[]
    /** Makes a token and resolves to its text, which is shown once. */
    onMint: (input: { label: string; expiresInDays: number | null }) => Promise<string>
    onRevoke: (id: string) => Promise<void>
    /** The request header a command-line tool sends the token in. */
    header?: string
    /**
     * The time a row's status is judged by, in milliseconds: when the host's clock is not the browser's (the static
     * demo's, which its Simulator moves on). Left out, the time the section was drawn.
     */
    nowMs?: number
}) {
    const t = useTranslations('personalTokens')
    const locale = useLocale()
    const timeZone = useDisplayTimeZone()
    const [label, setLabel] = useState('')
    const [expiry, setExpiry] = useState<string>('90')
    const [secret, setSecret] = useState<string | null>(null)
    const [confirming, setConfirming] = useState<string | null>(null)
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState<string | null>(null)

    const trimmed = label.trim()
    // When the list was drawn: a token that lapses meanwhile shows as expired at the next refresh.
    const [drawnAt] = useState(() => Date.now())
    const now = nowMs ?? drawnAt

    async function mint() {
        setBusy(true)
        setError(null)
        try {
            const text = await onMint({ label: trimmed, expiresInDays: expiry === 'never' ? null : Number(expiry) })
            setSecret(text)
            setLabel('')
        } catch (caught) {
            const message = caught instanceof Error ? caught.message : ''
            const known = (KNOWN_ERRORS as readonly string[]).includes(message)
            setError(known ? t(`errors.${message as (typeof KNOWN_ERRORS)[number]}`) : t('errors.failed'))
        } finally {
            setBusy(false)
        }
    }

    async function revoke(id: string) {
        setBusy(true)
        setError(null)
        try {
            await onRevoke(id)
            setConfirming(null)
        } catch {
            setError(t('errors.revokeFailed'))
        } finally {
            setBusy(false)
        }
    }

    const when = (value: string) => formatInstant(value, { locale, style: 'day', timeZone, unsetTimeZone: 'UTC' })

    function statusOf(row: PersonalTokenRow): { text: string; active: boolean; state: string } {
        if (row.revokedAt !== null) {
            const why = row.revokedReason === null ? t('status.revoked') : t(`revokedReason.${row.revokedReason}`)
            return { text: why, active: false, state: 'revoked' }
        }
        if (row.expiresAt !== null && new Date(row.expiresAt).getTime() <= now)
            return { text: t('status.expired'), active: false, state: 'expired' }
        return { text: t('status.active'), active: true, state: 'active' }
    }

    return (
        <Card withBorder padding="lg" radius="md" data-testid="personal-tokens">
            <Title order={2} size="h3" mb="md">
                {t('title')}
            </Title>
            <Stack gap="lg">
                <Text size="sm" c="gray.7">
                    {t('hint', { header })}
                </Text>
                <form
                    data-testid="personal-tokens-form"
                    onSubmit={(event) => {
                        event.preventDefault()
                        if (trimmed !== '' && !busy) void mint()
                    }}
                >
                    <Group align="flex-end" gap="sm">
                        <TextInput
                            label={t('labelLabel')}
                            value={label}
                            maxLength={LABEL_MAX}
                            required
                            onChange={(event) => setLabel(event.currentTarget.value)}
                        />
                        <Select
                            label={t('expiryLabel')}
                            allowDeselect={false}
                            value={expiry}
                            onChange={(value) => setExpiry(value ?? '90')}
                            data={EXPIRY_CHOICES.map((choice) => ({
                                value: choice,
                                label:
                                    choice === 'never' ? t('expiryNever') : t('expiryDays', { days: Number(choice) }),
                            }))}
                        />
                        <Button type="submit" disabled={busy || trimmed === ''} data-testid="personal-tokens-create">
                            {t('create')}
                        </Button>
                    </Group>
                </form>
                {error !== null ? (
                    <Text size="sm" c="red.8" role="alert" data-testid="personal-tokens-error">
                        {error}
                    </Text>
                ) : null}
                {secret !== null ? (
                    <Alert color="yellow" title={t('secretTitle')} data-testid="personal-tokens-secret">
                        <Stack gap="xs">
                            <Text size="sm">{t('secretHint')}</Text>
                            <Code block data-testid="personal-tokens-secret-text">
                                {secret}
                            </Code>
                            <Group>
                                <CopyButton value={secret}>
                                    {({ copied, copy }) => (
                                        <Button variant="light" onClick={copy}>
                                            {copied ? t('copied') : t('copy')}
                                        </Button>
                                    )}
                                </CopyButton>
                                <Button
                                    variant="default"
                                    data-testid="personal-tokens-done"
                                    onClick={() => setSecret(null)}
                                >
                                    {t('done')}
                                </Button>
                            </Group>
                        </Stack>
                    </Alert>
                ) : null}
                {tokens.length === 0 ? (
                    <Text size="sm" c="gray.7" data-testid="personal-tokens-empty">
                        {t('empty')}
                    </Text>
                ) : (
                    <Table.ScrollContainer minWidth={560}>
                        <Table>
                            <Table.Thead>
                                <Table.Tr>
                                    <Table.Th>{t('columns.label')}</Table.Th>
                                    <Table.Th>{t('columns.team')}</Table.Th>
                                    <Table.Th>{t('columns.created')}</Table.Th>
                                    <Table.Th>{t('columns.expires')}</Table.Th>
                                    <Table.Th>{t('columns.lastUsed')}</Table.Th>
                                    <Table.Th>{t('columns.status')}</Table.Th>
                                    <Table.Th>
                                        <VisuallyHidden>{t('columns.actions')}</VisuallyHidden>
                                    </Table.Th>
                                </Table.Tr>
                            </Table.Thead>
                            <Table.Tbody>
                                {tokens.map((row) => {
                                    const status = statusOf(row)
                                    return (
                                        <Table.Tr
                                            key={row.id}
                                            data-testid="personal-tokens-row"
                                            data-state={status.state}
                                        >
                                            <Table.Td>{row.label}</Table.Td>
                                            <Table.Td>{row.teamName ?? t('blank')}</Table.Td>
                                            <Table.Td>{when(row.createdAt)}</Table.Td>
                                            <Table.Td>
                                                {row.expiresAt === null ? t('never') : when(row.expiresAt)}
                                            </Table.Td>
                                            <Table.Td>
                                                {row.lastUsedAt === null ? t('neverUsed') : when(row.lastUsedAt)}
                                            </Table.Td>
                                            <Table.Td>{status.text}</Table.Td>
                                            <Table.Td>
                                                {status.active ? (
                                                    confirming === row.id ? (
                                                        <Group gap="xs" wrap="nowrap">
                                                            <Text size="sm">{t('revokeConfirm')}</Text>
                                                            <Button
                                                                size="compact-sm"
                                                                color="red"
                                                                disabled={busy}
                                                                data-testid="personal-tokens-revoke-yes"
                                                                onClick={() => void revoke(row.id)}
                                                            >
                                                                {t('yes')}
                                                            </Button>
                                                            <Button
                                                                size="compact-sm"
                                                                variant="default"
                                                                disabled={busy}
                                                                data-testid="personal-tokens-revoke-no"
                                                                onClick={() => setConfirming(null)}
                                                            >
                                                                {t('no')}
                                                            </Button>
                                                        </Group>
                                                    ) : (
                                                        <Button
                                                            size="compact-sm"
                                                            variant="light"
                                                            color="red"
                                                            disabled={busy}
                                                            aria-label={t('revokeAria', { label: row.label })}
                                                            data-testid="personal-tokens-revoke"
                                                            onClick={() => setConfirming(row.id)}
                                                        >
                                                            {t('revoke')}
                                                        </Button>
                                                    )
                                                ) : null}
                                            </Table.Td>
                                        </Table.Tr>
                                    )
                                })}
                            </Table.Tbody>
                        </Table>
                    </Table.ScrollContainer>
                )}
            </Stack>
        </Card>
    )
}
