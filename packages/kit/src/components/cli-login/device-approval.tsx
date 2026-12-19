'use client'

import { Button, Card, Code, Group, Select, Stack, Text, TextInput, Title } from '@mantine/core'
import { useFormatter, useNow, useTranslations } from 'next-intl'
import { useState } from 'react'

const LABEL_MAX = 100
const CODE_MAX = 16
const EXPIRY_CHOICES = ['30', '90', '365', 'never'] as const
const KNOWN_ERRORS = ['too-many', 'invalid-label', 'invalid-expiry', 'team-changed'] as const

/**
 * The page of the device login (RFC 8628, safeinsights/sssb#108 phase 3): a person signed in TYPES the code a
 * terminal shows, sees which tool asked, and approves or denies it. The code is never read from the address, so a link
 * cannot carry one: the component takes no query and reads no location. Router-agnostic: the glue owns the requests
 * and the step-up.
 */
export function DeviceApproval({
    team,
    onLookUp,
    onDecide,
}: {
    /** The session's active team, as the page knows it. */
    team: string
    /** Null when no waiting request has this code; a rejection with the message `too-many` is a rate limit. */
    onLookUp: (userCode: string) => Promise<{ label: string; requestedAt: string } | null>
    /** False when the code no longer names a waiting request. */
    onDecide: (input: {
        userCode: string
        approve: boolean
        label: string
        expiresInDays: number | null
        /** The team shown: the route refuses the decision when the session's active team is no longer it. */
        team: string
    }) => Promise<boolean>
}) {
    const t = useTranslations('deviceLogin')
    const format = useFormatter()
    const now = useNow()
    const [step, setStep] = useState<'enter' | 'confirm' | 'done' | 'denied'>('enter')
    const [code, setCode] = useState('')
    const [found, setFound] = useState<{ label: string; requestedAt: string } | null>(null)
    const [label, setLabel] = useState('')
    const [expiry, setExpiry] = useState<string>('90')
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState<string | null>(null)

    function reasonOf(caught: unknown): string {
        const message = caught instanceof Error ? caught.message : ''
        return (KNOWN_ERRORS as readonly string[]).includes(message)
            ? t(`errors.${message as (typeof KNOWN_ERRORS)[number]}`)
            : t('errors.failed')
    }

    async function lookUp() {
        setBusy(true)
        setError(null)
        try {
            const result = await onLookUp(code.trim())
            if (result === null) {
                setError(t('errors.unknown'))
                return
            }
            setFound(result)
            setLabel(result.label)
            setStep('confirm')
        } catch (caught) {
            setError(reasonOf(caught))
        } finally {
            setBusy(false)
        }
    }

    async function decide(approve: boolean) {
        setBusy(true)
        setError(null)
        try {
            const decided = await onDecide({
                userCode: code.trim(),
                approve,
                label: approve ? label.trim() : '',
                expiresInDays: approve && expiry !== 'never' ? Number(expiry) : null,
                team,
            })
            if (!decided) {
                setError(t('errors.expired'))
                setStep('enter')
                return
            }
            setStep(approve ? 'done' : 'denied')
        } catch (caught) {
            setError(reasonOf(caught))
        } finally {
            setBusy(false)
        }
    }

    return (
        <Card withBorder padding="lg" radius="md" data-testid="device-approval">
            <Title order={1} size="h3" mb="md">
                {t('title')}
            </Title>
            <Stack gap="md">
                {step === 'enter' ? (
                    <form
                        onSubmit={(event) => {
                            event.preventDefault()
                            void lookUp()
                        }}
                    >
                        <Stack gap="md">
                            <Text size="sm">{t('intro')}</Text>
                            <TextInput
                                label={t('codeLabel')}
                                value={code}
                                maxLength={CODE_MAX}
                                autoComplete="off"
                                spellCheck={false}
                                styles={{ input: { textTransform: 'uppercase' } }}
                                data-testid="device-code"
                                onChange={(event) => setCode(event.currentTarget.value)}
                            />
                            <Group>
                                <Button
                                    type="submit"
                                    disabled={busy || code.trim() === ''}
                                    data-testid="device-continue"
                                >
                                    {t('continue')}
                                </Button>
                            </Group>
                        </Stack>
                    </form>
                ) : null}
                {step === 'confirm' && found !== null ? (
                    <>
                        {/* The CLI chose its label, so it is shown apart from SSSB's own words, never inside them. */}
                        <Text size="sm">
                            {t('confirmAsked', { when: format.relativeTime(new Date(found.requestedAt), now) })}
                        </Text>
                        <Code block data-testid="device-requester">
                            {found.label}
                        </Code>
                        <Text size="sm">{t('confirmIntro', { team })}</Text>
                        <TextInput
                            label={t('labelLabel')}
                            value={label}
                            maxLength={LABEL_MAX}
                            required
                            data-testid="device-label"
                            onChange={(event) => setLabel(event.currentTarget.value)}
                        />
                        <Select
                            label={t('expiryLabel')}
                            allowDeselect={false}
                            value={expiry}
                            data-testid="device-expiry"
                            onChange={(value) => setExpiry(value ?? '90')}
                            data={EXPIRY_CHOICES.map((choice) => ({
                                value: choice,
                                label:
                                    choice === 'never' ? t('expiryNever') : t('expiryDays', { days: Number(choice) }),
                            }))}
                        />
                        <Group>
                            <Button
                                disabled={busy || label.trim() === ''}
                                data-testid="device-approve"
                                onClick={() => void decide(true)}
                            >
                                {t('approve')}
                            </Button>
                            <Button
                                variant="default"
                                disabled={busy}
                                data-testid="device-deny"
                                onClick={() => void decide(false)}
                            >
                                {t('deny')}
                            </Button>
                            <Button
                                variant="subtle"
                                disabled={busy}
                                data-testid="device-another"
                                onClick={() => {
                                    setError(null)
                                    setStep('enter')
                                }}
                            >
                                {t('another')}
                            </Button>
                        </Group>
                    </>
                ) : null}
                {error !== null ? (
                    <Text size="sm" c="red.8" role="alert" data-testid="device-error">
                        {error}
                    </Text>
                ) : null}
                {step === 'done' ? (
                    <Text role="status" data-testid="device-done">
                        {t('done')}
                    </Text>
                ) : null}
                {step === 'denied' ? (
                    <Text role="status" data-testid="device-denied">
                        {t('denied')}
                    </Text>
                ) : null}
            </Stack>
        </Card>
    )
}
