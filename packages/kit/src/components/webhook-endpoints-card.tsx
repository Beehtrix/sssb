'use client'

import { Badge, Button, Card, Code, Group, MultiSelect, Stack, Switch, Text, TextInput, Title } from '@mantine/core'
import { useLocale, useTranslations } from 'next-intl'
import { useCallback, useEffect, useRef, useState } from 'react'
import { formatInstant } from '../core/time-zone'
import { useKitFetch } from './kit-fetch'
import { useDisplayTimeZone } from './time-zone'

export interface WebhookEndpointItem {
    id: string
    url: string
    eventKinds: string[]
    enabled: boolean
    createdAt: string
}

/**
 * Router-agnostic outbound-webhook endpoints card, the two-list card pattern: an org
 * admin lists, adds, enables/disables and removes egress endpoints for the active team. Presentational
 * only — the glue owns fetching + the authorize()-gated mutations. The shared secret is generated
 * server-side and shown ONCE, right after create (house-simple: it's not retrievable again); the card
 * surfaces it in a dismissible callout so the admin can copy it into their receiver.
 */
export function WebhookEndpointsCard({
    endpoints,
    eventKindOptions,
    newSecret,
    onCreate,
    onToggle,
    onDelete,
    onDismissSecret,
}: {
    endpoints: WebhookEndpointItem[]
    /** The registered event kinds an endpoint may subscribe to (packages/kit/src/core/webhook-events.ts). */
    eventKindOptions: string[]
    /** Set once immediately after a create — the plaintext secret to show exactly once. */
    newSecret: string | null
    onCreate: (input: { url: string; eventKinds: string[] }) => Promise<void>
    onToggle: (id: string, enabled: boolean) => Promise<void>
    onDelete: (id: string) => Promise<void>
    onDismissSecret: () => void
}) {
    const t = useTranslations('webhooks')
    const [url, setUrl] = useState('')
    const [kinds, setKinds] = useState<string[]>([])
    const [busy, setBusy] = useState(false)
    const [failed, setFailed] = useState(false)

    return (
        <Card withBorder padding="lg" radius="md" data-testid="webhook-endpoints-card">
            <Stack gap="md">
                <Title order={2} size="h3">
                    {t('cardTitle')}
                </Title>
                <Text size="sm" c="gray.7">
                    {t('cardDescription')}
                </Text>

                {newSecret ? (
                    <Card withBorder padding="md" radius="sm" bg="yellow.0" data-testid="webhook-new-secret">
                        <Stack gap="xs">
                            <Text size="sm" fw={600}>
                                {t('secretHeading')}
                            </Text>
                            <Text size="xs" c="gray.7">
                                {t('secretOnce')}
                            </Text>
                            <Code data-testid="webhook-new-secret-value">{newSecret}</Code>
                            <Button
                                variant="default"
                                size="xs"
                                data-testid="webhook-secret-dismiss"
                                style={{ alignSelf: 'flex-start' }}
                                onClick={onDismissSecret}
                            >
                                {t('secretDismiss')}
                            </Button>
                        </Stack>
                    </Card>
                ) : null}

                {endpoints.length === 0 ? (
                    <Text size="sm" c="gray.7" data-testid="webhook-endpoints-empty">
                        {t('endpointsEmpty')}
                    </Text>
                ) : (
                    <Stack gap="xs" data-testid="webhook-endpoints-list">
                        {endpoints.map((endpoint) => (
                            <Group
                                key={endpoint.id}
                                justify="space-between"
                                wrap="nowrap"
                                data-testid={`webhook-endpoint-${endpoint.id}`}
                            >
                                <Stack gap={2} style={{ minWidth: 0 }}>
                                    <Text size="sm" fw={600} truncate>
                                        {endpoint.url}
                                    </Text>
                                    <Group gap={4} wrap="wrap">
                                        {endpoint.eventKinds.map((kind) => (
                                            <Badge key={kind} variant="light" radius="sm" color="blue">
                                                {kind}
                                            </Badge>
                                        ))}
                                    </Group>
                                </Stack>
                                <Group gap="sm" wrap="nowrap">
                                    <Switch
                                        checked={endpoint.enabled}
                                        aria-label={t('toggleAriaLabel')}
                                        data-testid={`webhook-endpoint-toggle-${endpoint.id}`}
                                        disabled={busy}
                                        onChange={(event) => {
                                            setBusy(true)
                                            void onToggle(endpoint.id, event.currentTarget.checked).finally(() =>
                                                setBusy(false),
                                            )
                                        }}
                                    />
                                    <Button
                                        size="xs"
                                        variant="default"
                                        color="red"
                                        disabled={busy}
                                        data-testid={`webhook-endpoint-delete-${endpoint.id}`}
                                        onClick={() => {
                                            setBusy(true)
                                            void onDelete(endpoint.id).finally(() => setBusy(false))
                                        }}
                                    >
                                        {t('deleteButton')}
                                    </Button>
                                </Group>
                            </Group>
                        ))}
                    </Stack>
                )}

                <Stack gap="xs">
                    <TextInput
                        label={t('urlLabel')}
                        placeholder={t('urlPlaceholder')}
                        value={url}
                        data-testid="webhook-url"
                        onChange={(event) => setUrl(event.currentTarget.value)}
                    />
                    <MultiSelect
                        label={t('eventKindsLabel')}
                        data={eventKindOptions.map((kind) => ({ value: kind, label: kind }))}
                        value={kinds}
                        data-testid="webhook-event-kinds"
                        onChange={setKinds}
                    />
                    <Button
                        loading={busy}
                        disabled={!url.trim() || kinds.length === 0}
                        data-testid="webhook-create"
                        style={{ alignSelf: 'flex-start' }}
                        onClick={() => {
                            setBusy(true)
                            setFailed(false)
                            onCreate({ url: url.trim(), eventKinds: kinds })
                                .then(() => {
                                    setUrl('')
                                    setKinds([])
                                })
                                // A refused create keeps what was typed, and says it did not happen.
                                .catch(() => setFailed(true))
                                .finally(() => setBusy(false))
                        }}
                    >
                        {t('createButton')}
                    </Button>
                    {failed ? (
                        <Text size="sm" c="red.8" role="alert" data-testid="webhook-create-failed">
                            {t('createFailed')}
                        </Text>
                    ) : null}
                </Stack>
            </Stack>
        </Card>
    )
}

/** One delivery as `WebhookDeliveriesCard` shows it: `DeliveryView` (`@sssb/kit/db/webhooks`), as the route sends it. */
export interface WebhookDeliveryItem {
    id: string
    endpointId: string
    endpointUrl: string
    eventKind: string
    status: 'pending' | 'delivered' | 'failed' | 'dead'
    attemptCount: number
    nextAttemptAt: string
    lastError: string | null
    createdAt: string
    deliveredAt: string | null
}

const STATUS_COLOR: Record<WebhookDeliveryItem['status'], string> = {
    pending: 'gray',
    delivered: 'green',
    failed: 'orange',
    dead: 'red',
}

/**
 * Router-agnostic list of the team's webhook deliveries (safeinsights/sssb#1115), newest first, for the admins who
 * manage its endpoints: each delivery's event, endpoint, status, attempts, when it was queued, and what its last attempt
 * answered. Presentational only: `useWebhookEndpoints` reads the pages (`webhookDeliveriesGET`). Each row is
 * `webhook-delivery-row-<id>`, and its parts carry ids of their own (`webhook-delivery-status-<id>`), so a spec counts
 * rows by the row prefix alone.
 */
export function WebhookDeliveriesCard({
    deliveries,
    hasMore,
    loading,
    onMore,
    onRefresh,
}: {
    deliveries: WebhookDeliveryItem[]
    /** There is an older page to read. */
    hasMore: boolean
    loading: boolean
    onMore: () => void
    onRefresh: () => void
}) {
    const t = useTranslations('webhooks')
    const locale = useLocale()
    const timeZone = useDisplayTimeZone()
    return (
        <Card withBorder padding="lg" radius="md" data-testid="webhook-deliveries-card">
            <Stack gap="md">
                <Group justify="space-between" wrap="nowrap">
                    <Title order={2} size="h3">
                        {t('deliveriesTitle')}
                    </Title>
                    <Button
                        size="xs"
                        variant="default"
                        loading={loading}
                        data-testid="webhook-deliveries-refresh"
                        onClick={onRefresh}
                    >
                        {t('deliveriesRefresh')}
                    </Button>
                </Group>
                {deliveries.length === 0 ? (
                    <Text size="sm" c="gray.7" data-testid="webhook-deliveries-empty">
                        {t('deliveriesEmpty')}
                    </Text>
                ) : (
                    <Stack gap="sm" data-testid="webhook-deliveries-list">
                        {deliveries.map((delivery) => (
                            <Stack key={delivery.id} gap={2} data-testid={`webhook-delivery-row-${delivery.id}`}>
                                <Group gap="xs" wrap="wrap">
                                    <Badge variant="light" radius="sm" color="blue">
                                        {delivery.eventKind}
                                    </Badge>
                                    <Badge
                                        variant="light"
                                        radius="sm"
                                        color={STATUS_COLOR[delivery.status] ?? 'gray'}
                                        data-testid={`webhook-delivery-status-${delivery.id}`}
                                    >
                                        {t(`deliveryStatus.${delivery.status}`)}
                                    </Badge>
                                    <Text size="xs" c="gray.7">
                                        {t('deliveryAttempts', { count: delivery.attemptCount })}
                                    </Text>
                                </Group>
                                <Text size="sm" truncate>
                                    {delivery.endpointUrl}
                                </Text>
                                <Text size="xs" c="gray.7">
                                    {t('deliveryQueued', {
                                        when: formatInstant(delivery.createdAt, {
                                            locale,
                                            style: 'dateTime',
                                            timeZone,
                                        }),
                                    })}
                                </Text>
                                {delivery.lastError ? (
                                    <Text size="xs" c="red.8" data-testid={`webhook-delivery-error-${delivery.id}`}>
                                        {t('deliveryLastError', { error: delivery.lastError })}
                                    </Text>
                                ) : null}
                            </Stack>
                        ))}
                    </Stack>
                )}
                {hasMore ? (
                    <Button
                        size="xs"
                        variant="default"
                        loading={loading}
                        data-testid="webhook-deliveries-more"
                        style={{ alignSelf: 'flex-start' }}
                        onClick={onMore}
                    >
                        {t('deliveriesMore')}
                    </Button>
                ) : null}
            </Stack>
        </Card>
    )
}

/**
 * The calls the endpoints and deliveries cards make, against SSSB's handlers mounted where
 * `@sssb/kit/server-lib/webhook-endpoint-handlers` says (`/api/webhook-endpoints`, `/api/webhook-endpoints/[id]`,
 * `/api/webhook-deliveries`; safeinsights/sssb#1115), through `useKitFetch`. Spread each half onto its card, on the team
 * page, for the people who manage the team (the handlers refuse everyone else):
 *
 *     const webhooks = useWebhookEndpoints({ run, enabled: canManage })
 *     <WebhookEndpointsCard {...webhooks.endpointsCard} eventKindOptions={[...WEBHOOK_EVENT_KINDS]} />
 *     <WebhookDeliveriesCard {...webhooks.deliveriesCard} />
 *
 * `run` is the app's step-up (`useStepUp`'s or `useSecondFactorStepUp`'s `run`): registering an endpoint may be asked
 * for a recent second factor, and `run` asks for it and makes the call once more. With `enabled` false it reads
 * nothing. A refused registration rejects, so the card keeps what was typed; the lists are read again after each change.
 */
export function useWebhookEndpoints({
    run,
    enabled = true,
    endpointsPath = '/api/webhook-endpoints',
    deliveriesPath = '/api/webhook-deliveries',
}: {
    run: (call: () => Promise<Response>) => Promise<Response>
    /** Whether the person may manage the team's endpoints: when false, nothing is read. */
    enabled?: boolean
    /** Where `webhookEndpointsGET` and `createWebhookEndpointPOST` are mounted, the `[id]` handlers below it. */
    endpointsPath?: string
    /** Where `webhookDeliveriesGET` is mounted. */
    deliveriesPath?: string
}) {
    const fetchKit = useKitFetch()
    const [endpoints, setEndpoints] = useState<WebhookEndpointItem[]>([])
    const [newSecret, setNewSecret] = useState<string | null>(null)
    const [deliveries, setDeliveries] = useState<WebhookDeliveryItem[]>([])
    const [nextCursor, setNextCursor] = useState<string | null>(null)
    const [loading, setLoading] = useState(false)

    // Monotonic guards: a change refreshes while an older read may still be under way, and an older answer that lands
    // last must not overwrite the newer list on screen.
    const endpointsSeq = useRef(0)
    const deliveriesSeq = useRef(0)
    // The first page being read again (its sequence number), during which an older page is not asked for: its cursor
    // would be the old list's, and the read it supersedes would leave the old rows on screen.
    const refreshing = useRef<number | null>(null)

    const refreshEndpoints = useCallback(async () => {
        const seq = ++endpointsSeq.current
        // A read that cannot connect (offline, or failing past its retries) leaves the list as it was.
        const response = await fetchKit(endpointsPath).catch(() => null)
        if (!response?.ok) return
        const data = (await response.json()) as { endpoints: WebhookEndpointItem[] }
        if (seq === endpointsSeq.current) setEndpoints(data.endpoints)
    }, [fetchKit, endpointsPath])

    /**
     * The first page again (`cursor` null), or the page after `cursor`, appended. The buttons that ask for one set
     * `loading` first; the read clears it once the newest read has answered.
     */
    const readDeliveries = useCallback(
        async (cursor: string | null) => {
            const seq = ++deliveriesSeq.current
            if (cursor === null) refreshing.current = seq
            try {
                const query = cursor === null ? '' : `?cursor=${encodeURIComponent(cursor)}`
                const response = await fetchKit(`${deliveriesPath}${query}`).catch(() => null)
                if (!response?.ok || seq !== deliveriesSeq.current) return
                const data = (await response.json()) as { deliveries: WebhookDeliveryItem[]; nextCursor: string | null }
                if (seq !== deliveriesSeq.current) return
                setDeliveries((shown) => (cursor === null ? data.deliveries : [...shown, ...data.deliveries]))
                setNextCursor(data.nextCursor)
            } finally {
                if (refreshing.current === seq) refreshing.current = null
                if (seq === deliveriesSeq.current) setLoading(false)
            }
        },
        [fetchKit, deliveriesPath],
    )

    useEffect(() => {
        if (!enabled) return
        void refreshEndpoints()
        void readDeliveries(null)
    }, [enabled, refreshEndpoints, readDeliveries])

    const endpoint = (id: string) => `${endpointsPath}/${encodeURIComponent(id)}`
    /** After a change: both lists again, a list that cannot be read not failing the change, which happened. */
    const afterChange = () =>
        Promise.all([refreshEndpoints(), readDeliveries(null)]).then(
            () => undefined,
            () => undefined,
        )

    return {
        endpointsCard: {
            endpoints,
            newSecret,
            onDismissSecret: () => setNewSecret(null),
            onCreate: async (input: { url: string; eventKinds: string[] }) => {
                const response = await run(() =>
                    fetchKit(endpointsPath, {
                        method: 'POST',
                        headers: { 'content-type': 'application/json' },
                        body: JSON.stringify(input),
                    }),
                )
                if (!response.ok) throw new Error(`POST ${endpointsPath} answered ${response.status}`)
                const { secret } = (await response.json()) as { id: string; secret: string }
                setNewSecret(secret)
                await afterChange()
            },
            // A toggle or a removal that fails (refused, or unable to connect) leaves the lists as they were.
            onToggle: async (id: string, on: boolean) => {
                const response = await fetchKit(endpoint(id), {
                    method: 'PATCH',
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify({ enabled: on }),
                }).catch(() => null)
                if (response?.ok) await afterChange()
            },
            onDelete: async (id: string) => {
                const response = await fetchKit(endpoint(id), { method: 'DELETE' }).catch(() => null)
                if (response?.ok) await afterChange()
            },
        },
        deliveriesCard: {
            deliveries,
            hasMore: nextCursor !== null,
            loading,
            onMore: () => {
                if (nextCursor === null || refreshing.current !== null) return
                setLoading(true)
                void readDeliveries(nextCursor)
            },
            onRefresh: () => {
                setLoading(true)
                void readDeliveries(null)
            },
        },
    }
}
