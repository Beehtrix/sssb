'use client'

import { Button, Stack, Text, TextInput, Title } from '@mantine/core'
import { useTranslations } from 'next-intl'
import { useEffect, useId, useRef, useState, type SubmitEvent } from 'react'
import { normalizeBackupCode } from '../../core/second-factor'
import type { ProofNeeded, SecondFactorProof } from '../../ports/second-factor'
import { DemoFill } from '../demo-fill/demo-fill'

/** Why a proof was not taken, in the words of `SecondFactorOutcome`'s refusals. */
export type ConfirmIdentityError = 'invalid-code' | 'too-many-attempts' | 'failed'

const ERROR_COPY = {
    'invalid-code': 'confirmIdentityError',
    'too-many-attempts': 'confirmIdentityTooManyAttempts',
    failed: 'confirmIdentityFailed',
} as const

/** The kinds of code the step can ask for, in the order it offers them. */
type CodeKind = 'phone' | 'authenticator' | 'backup'

const CODE_LABEL = {
    phone: 'codeLabelPhone',
    authenticator: 'codeLabelAuthenticator',
    backup: 'codeLabelBackup',
} as const

const CODE_CHOICE = {
    phone: 'codeChoiceTextMessage',
    authenticator: 'codeChoiceAuthenticator',
    backup: 'codeChoiceBackup',
} as const

/**
 * "Prove it is you again" before a sensitive change, driven by what the client asks for (`needs`): the account's
 * password when it names `password`, and a code when it names `code` (from the authenticator app, or a backup code) or
 * `phone-code` (the code the client has just texted to the person's phone, offered first), with a button that moves to
 * the next kind of code it may take. It knows no identity provider and decides nothing: it hands what was typed to
 * `onSubmit`, which answers when the proof has been tried, and says `error` if it was not taken.
 *
 * What was typed is kept only until it has been submitted: after every submission the fields are emptied, so a wrong
 * proof is typed again and never lingers in the page. Opening the step moves focus to its first field.
 *
 * In a simulated world each field but a texted code has the demo fill beside it (`DemoFill`), which types the session's
 * own person's secret; everywhere else it renders nothing.
 */
export function ConfirmIdentityStep({
    needs,
    error,
    busy,
    onSubmit,
    onCancel,
}: {
    needs: readonly ProofNeeded[]
    error: ConfirmIdentityError | null
    busy: boolean
    /** Tries the proof. It settles whatever the answer: a refusal comes back as `error`, never as a rejection. */
    onSubmit: (proof: SecondFactorProof) => Promise<void>
    onCancel: () => void
}) {
    const t = useTranslations('auth')
    const id = useId()
    const wantsPassword = needs.includes('password')
    const kinds: readonly CodeKind[] = [
        ...(needs.includes('phone-code') ? (['phone'] as const) : []),
        ...(needs.includes('code') ? (['authenticator', 'backup'] as const) : []),
    ]
    const wantsCode = kinds.length > 0
    const [password, setPassword] = useState('')
    const [code, setCode] = useState('')
    const [kind, setKind] = useState<CodeKind>(kinds[0] ?? 'authenticator')
    const nextKind = kinds[(kinds.indexOf(kind) + 1) % kinds.length] ?? kind
    const passwordField = useRef<HTMLInputElement>(null)
    const codeField = useRef<HTMLInputElement>(null)

    const focusFirst = () => (passwordField.current ?? codeField.current)?.focus()
    useEffect(focusFirst, [])

    // The code field is a new element for each kind (its autofill attributes differ), so focus follows it.
    const shown = useRef(kind)
    useEffect(() => {
        if (shown.current === kind) return
        shown.current = kind
        codeField.current?.focus()
    }, [kind])

    async function submit(event: SubmitEvent<HTMLFormElement>) {
        event.preventDefault()
        if (busy) return
        // Authenticator apps print a code in groups; the provider wants its characters alone.
        // A backup code is shown as `xxxxx-xxxxx`, so what is pasted may carry the hyphen and capitals the code never had.
        const typed = kind === 'backup' ? normalizeBackupCode(code) : code.replace(/\s/g, '')
        if ((wantsPassword && password === '') || (wantsCode && typed === '')) return
        const proof: SecondFactorProof = {
            ...(wantsPassword ? { password } : {}),
            ...(wantsCode ? { code: typed, kind } : {}),
        }
        setPassword('')
        setCode('')
        await onSubmit(proof)
        focusFirst()
    }

    return (
        <form onSubmit={(event) => void submit(event)} data-testid="confirm-identity">
            <Stack role="group" aria-labelledby={`${id}-title`} aria-describedby={`${id}-lead`}>
                <Title order={2} size="h4" id={`${id}-title`}>
                    {t('confirmIdentityTitle')}
                </Title>
                <Text size="sm" id={`${id}-lead`}>
                    {t('confirmIdentityLead')}
                </Text>
                {wantsCode && kind === 'phone' ? (
                    <Text size="sm" data-testid="confirm-identity-phone-sent">
                        {t('confirmIdentityPhoneSent')}
                    </Text>
                ) : null}
                {wantsPassword ? (
                    <TextInput
                        ref={passwordField}
                        type="password"
                        label={t('confirmIdentityPasswordLabel')}
                        name="password"
                        required
                        value={password}
                        onChange={(event) => setPassword(event.currentTarget.value)}
                        error={error !== null}
                        // Mantine's error red is too pale for text; the border, aria-invalid and the alert say it is wrong.
                        styles={{ input: { color: 'var(--mantine-color-text)' } }}
                        autoComplete="current-password"
                        data-testid="confirm-identity-password"
                    />
                ) : null}
                {wantsPassword ? (
                    <DemoFill
                        secret={{ kind: 'password' }}
                        onFill={(value) => {
                            setPassword(value)
                            passwordField.current?.focus()
                        }}
                    />
                ) : null}
                {wantsCode ? (
                    <TextInput
                        key={kind}
                        ref={codeField}
                        label={t(CODE_LABEL[kind])}
                        name="code"
                        required
                        value={code}
                        onChange={(event) => setCode(event.currentTarget.value)}
                        error={error !== null}
                        styles={{ input: { color: 'var(--mantine-color-text)' } }}
                        // A backup code is no one-time-code: a password manager would fill the authenticator's instead.
                        autoComplete={kind === 'backup' ? 'off' : 'one-time-code'}
                        inputMode={kind === 'backup' ? 'text' : 'numeric'}
                        autoCapitalize="none"
                        spellCheck={false}
                        data-testid="confirm-identity-code"
                    />
                ) : null}
                {wantsCode && kind !== 'phone' ? (
                    <DemoFill
                        // Beside the field, a sibling of its own: a key the field's (`kind`) does not use.
                        key={`fill-${kind}`}
                        secret={{ kind: kind === 'backup' ? 'backup-code' : 'authenticator-code' }}
                        onFill={(value) => {
                            setCode(value)
                            codeField.current?.focus()
                        }}
                    />
                ) : null}
                {error ? (
                    <Text c="red.8" role="alert" data-testid="confirm-identity-error">
                        {t(ERROR_COPY[error])}
                    </Text>
                ) : null}
                <Button type="submit" loading={busy} data-testid="confirm-identity-submit">
                    {t('confirmIdentitySubmit')}
                </Button>
                {kinds.length > 1 ? (
                    <Button
                        variant="default"
                        disabled={busy}
                        onClick={() => {
                            setKind(nextKind)
                            setCode('')
                        }}
                        data-testid="confirm-identity-switch"
                    >
                        {t(CODE_CHOICE[nextKind])}
                    </Button>
                ) : null}
                <Button variant="subtle" disabled={busy} onClick={onCancel} data-testid="confirm-identity-cancel">
                    {t('confirmIdentityCancel')}
                </Button>
            </Stack>
        </form>
    )
}
