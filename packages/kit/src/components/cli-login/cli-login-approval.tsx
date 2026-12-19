'use client'

import { Button, Card, Group, Select, Stack, Text, TextInput, Title } from '@mantine/core'
import { useTranslations } from 'next-intl'
import { useState } from 'react'
import { cliLoginRequestFrom, loopbackRedirectWith } from '../../core/cli-login'

const LABEL_MAX = 100
const EXPIRY_CHOICES = ['30', '90', '365', 'never'] as const
const KNOWN_ERRORS = ['invalid-request', 'invalid-label', 'invalid-expiry', 'erasing', 'too-many', 'late'] as const

/**
 * The approval page of the command-line login (safeinsights/sssb#108, phase 2): a person signed in approves, or
 * denies, a tool that asked for a personal API token. Router-agnostic: the glue owns the request (and the step-up) and
 * `navigate`. A request whose redirect is not a loopback one gets no button at all, since nothing may be sent there.
 * A rejection of `onApprove` whose Error message is a code the server answers shows that reason, else a generic one.
 */
export function CliLoginApproval({
    search,
    team,
    onApprove,
    navigate = (url) => window.location.assign(url),
}: {
    /** The page's query string, with or without its `?`. */
    search: string
    /** The team the token will act in: the session's active team, as the page knows it (its slug, or its name). */
    team: string
    /** Approves and resolves to the address to send the browser to. */
    onApprove: (input: {
        redirectUri: string
        codeChallenge: string
        state: string
        label: string
        expiresInDays: number | null
    }) => Promise<string>
    navigate?: (url: string) => void
}) {
    const t = useTranslations('cliLogin')
    const parsed = cliLoginRequestFrom(new URLSearchParams(search))
    const [label, setLabel] = useState(() => (parsed.ok && parsed.request.label !== '' ? parsed.request.label : null))
    const [expiry, setExpiry] = useState<string>('90')
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const [outcome, setOutcome] = useState<'approved' | 'denied' | null>(null)

    if (!parsed.ok && parsed.error === 'invalid-redirect') {
        return (
            <Card withBorder padding="lg" radius="md" data-testid="cli-login-invalid">
                <Title order={1} size="h3" mb="md">
                    {t('title')}
                </Title>
                <Text role="alert">{t('invalidRedirect')}</Text>
            </Card>
        )
    }
    if (!parsed.ok) {
        const { redirectUri, state } = parsed
        return (
            <Card withBorder padding="lg" radius="md" data-testid="cli-login-invalid">
                <Title order={1} size="h3" mb="md">
                    {t('title')}
                </Title>
                <Stack gap="md">
                    <Text role="alert">{t('invalidRequest')}</Text>
                    <Group>
                        <Button
                            variant="default"
                            data-testid="cli-login-return"
                            onClick={() =>
                                navigate(
                                    loopbackRedirectWith(redirectUri, {
                                        error: 'invalid_request',
                                        ...(state ? { state } : {}),
                                    }),
                                )
                            }
                        >
                            {t('returnToTool')}
                        </Button>
                    </Group>
                </Stack>
            </Card>
        )
    }

    const { request } = parsed
    const shownLabel = label ?? t('defaultLabel')
    const trimmed = shownLabel.trim()
    // The whole address, path included: the person sees exactly where the code will go.
    const address = request.redirectUri
    const finished = outcome !== null

    async function approve() {
        setBusy(true)
        setError(null)
        try {
            const url = await onApprove({
                redirectUri: request.redirectUri,
                codeChallenge: request.codeChallenge,
                state: request.state,
                label: trimmed,
                expiresInDays: expiry === 'never' ? null : Number(expiry),
            })
            setOutcome('approved')
            navigate(url)
        } catch (caught) {
            const message = caught instanceof Error ? caught.message : ''
            const known = (KNOWN_ERRORS as readonly string[]).includes(message)
            setError(known ? t(`errors.${message as (typeof KNOWN_ERRORS)[number]}`) : t('errors.failed'))
        } finally {
            setBusy(false)
        }
    }

    function deny() {
        setOutcome('denied')
        navigate(loopbackRedirectWith(request.redirectUri, { error: 'access_denied', state: request.state }))
    }

    return (
        <Card withBorder padding="lg" radius="md" data-testid="cli-login-approval">
            <Title order={1} size="h3" mb="md">
                {t('title')}
            </Title>
            <Stack gap="md">
                <Text size="sm">{t('intro', { team })}</Text>
                <Text size="sm" c="gray.7">
                    {t('address', { address })}
                </Text>
                {finished ? null : (
                    <>
                        <TextInput
                            label={t('labelLabel')}
                            value={shownLabel}
                            maxLength={LABEL_MAX}
                            required
                            data-testid="cli-login-label"
                            onChange={(event) => setLabel(event.currentTarget.value)}
                        />
                        <Select
                            label={t('expiryLabel')}
                            allowDeselect={false}
                            value={expiry}
                            data-testid="cli-login-expiry"
                            onChange={(value) => setExpiry(value ?? '90')}
                            data={EXPIRY_CHOICES.map((choice) => ({
                                value: choice,
                                label:
                                    choice === 'never' ? t('expiryNever') : t('expiryDays', { days: Number(choice) }),
                            }))}
                        />
                        <Group>
                            <Button
                                disabled={busy || trimmed === ''}
                                data-testid="cli-login-approve"
                                onClick={() => void approve()}
                            >
                                {t('approve')}
                            </Button>
                            <Button variant="default" disabled={busy} data-testid="cli-login-deny" onClick={deny}>
                                {t('deny')}
                            </Button>
                        </Group>
                    </>
                )}
                {error !== null ? (
                    <Text size="sm" c="red.8" role="alert" data-testid="cli-login-error">
                        {error}
                    </Text>
                ) : null}
                {outcome === 'approved' ? (
                    <Text role="status" data-testid="cli-login-done">
                        {t('done')}
                    </Text>
                ) : null}
                {outcome === 'denied' ? (
                    <Text role="status" data-testid="cli-login-denied">
                        {t('denied')}
                    </Text>
                ) : null}
            </Stack>
        </Card>
    )
}
