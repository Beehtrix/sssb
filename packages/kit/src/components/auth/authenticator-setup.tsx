'use client'

import { Button, Group, Stack, Text, TextInput, Title } from '@mantine/core'
import { useTranslations } from 'next-intl'
import { QRCodeSVG } from 'qrcode.react'
import { useEffect, useId, useRef, useState, type SubmitEvent } from 'react'
import type { AuthenticatorKey } from '../../ports/second-factor'
import { DemoFill } from '../demo-fill/demo-fill'
import { CopyButton } from './copy-button'

/** Why a code was not taken, as `SecondFactorOutcome`'s refusals say it. */
export type SetupError = 'invalid-code' | 'too-many-attempts' | 'failed'

const ERROR_COPY = {
    'invalid-code': 'securitySetupCodeError',
    'too-many-attempts': 'securityTooManyAttempts',
    failed: 'securityActionFailed',
} as const

/** The secret in groups of four, the way an authenticator app shows it: spans with no text between, so the text is the secret itself. */
function GroupedSecret({ secret }: { secret: string }) {
    const groups = secret.match(/.{1,4}/g) ?? []
    return (
        <Text ff="monospace" fz="lg" data-testid="security-secret" style={{ overflowWrap: 'anywhere' }}>
            {groups.map((group, index) => (
                <span key={index} style={{ display: 'inline-block', marginInlineEnd: '0.6em' }}>
                    {group}
                </span>
            ))}
        </Text>
    )
}

/**
 * Adding an authenticator app: a QR code of the key's URI, the secret as text with a copy button for a person who
 * cannot scan, and a six-digit code field that proves the app holds the secret. It knows no provider: `onConfirm`
 * tries the code and answers when it has, and a refusal comes back as `error`, leaving the person on the step with the
 * key still shown. Focus moves to the code field when the step opens. In a simulated world the code field has the demo
 * fill beside it (`DemoFill`), which types the code the app shows for this secret; everywhere else it renders nothing.
 */
export function AuthenticatorSetup({
    secretKey,
    error,
    busy,
    onConfirm,
    onCancel,
}: {
    secretKey: AuthenticatorKey
    error: SetupError | null
    busy: boolean
    onConfirm: (code: string) => Promise<void>
    onCancel: () => void
}) {
    const t = useTranslations('auth')
    const id = useId()
    const [code, setCode] = useState('')
    const field = useRef<HTMLInputElement>(null)
    useEffect(() => field.current?.focus(), [])

    async function submit(event: SubmitEvent<HTMLFormElement>) {
        event.preventDefault()
        const typed = code.replace(/\s/g, '')
        if (busy || typed === '') return
        setCode('')
        await onConfirm(typed)
        field.current?.focus()
    }

    return (
        <form onSubmit={(event) => void submit(event)} data-testid="security-setup">
            <Stack>
                <Title order={2} size="h3" tabIndex={-1} data-view-heading>
                    {t('securitySetupTitle')}
                </Title>
                <Text size="sm">{t('securitySetupLead')}</Text>
                {/* The picture is named once; the drawing under it says nothing a screen reader could use. */}
                <div role="img" aria-label={t('securityQrLabel')} data-testid="security-qr">
                    <QRCodeSVG value={secretKey.uri} size={176} marginSize={2} level="M" aria-hidden />
                </div>
                <Text size="sm" id={`${id}-secret`}>
                    {t('securitySecretLabel')}
                </Text>
                <div aria-labelledby={`${id}-secret`} role="group">
                    <GroupedSecret secret={secretKey.secret} />
                </div>
                <Group gap="sm">
                    <CopyButton text={secretKey.secret} label={t('securityCopySecret')} testId="security-copy-secret" />
                </Group>
                <TextInput
                    ref={field}
                    label={t('securitySetupCodeLabel')}
                    name="code"
                    required
                    value={code}
                    onChange={(event) => setCode(event.currentTarget.value)}
                    error={error !== null}
                    // Mantine's error red is too pale for text; the border, aria-invalid and the alert say it is wrong.
                    styles={{ input: { color: 'var(--mantine-color-text)' } }}
                    autoComplete="one-time-code"
                    inputMode="numeric"
                    spellCheck={false}
                    data-testid="security-code"
                />
                <DemoFill
                    secret={{ kind: 'setup-code' }}
                    onFill={(value) => {
                        setCode(value)
                        field.current?.focus()
                    }}
                />
                {error ? (
                    <Text c="red.8" role="alert" data-testid="security-setup-error">
                        {t(ERROR_COPY[error])}
                    </Text>
                ) : null}
                <Button type="submit" loading={busy} data-testid="security-setup-confirm">
                    {t('securitySetupConfirm')}
                </Button>
                <Button variant="subtle" disabled={busy} onClick={onCancel} data-testid="security-cancel">
                    {t('securityCancel')}
                </Button>
            </Stack>
        </form>
    )
}
