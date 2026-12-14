'use client'

import { Badge, Button, Card, Group, Select, Stack, Table, Text, TextInput, Title } from '@mantine/core'
import { useForm } from '@mantine/form'
import { useTranslations } from 'next-intl'
import type { ReactNode } from 'react'
import { useEffect, useRef, useState } from 'react'
import { isRole, mayManageMemberWithRole } from '../core/roles'
import { ScreenRoot, useScreenParts, type ScreenLayoutProps, type ScreenParts } from './parts'

export interface OrgMember {
    id: string
    name: string | null
    email: string
    role: string
    status: 'active' | 'invited'
}

/**
 * Role → Badge hue. Restricted to dark-based hues whose `light` variant clears WCAG AA at this small
 * bold size — yellow/orange/lime/green/teal land at ~2.7–4.4:1 (axe: color-contrast). Unknown roles
 * fall back to gray.
 */
const ROLE_COLORS: Record<string, string> = {
    admin: 'grape',
    staff: 'indigo',
    member: 'blue',
    guest: 'gray',
    restricted: 'violet',
}

function RoleBadge({ role }: { role: string }) {
    return (
        <Badge color={ROLE_COLORS[role] ?? 'gray'} variant="light" radius="sm">
            {role}
        </Badge>
    )
}

/** Inline "are you sure" for one row's destructive action. */
function Confirm({
    parts,
    text,
    busy,
    onConfirm,
    onCancel,
}: {
    parts: ScreenParts
    text: string
    busy: boolean
    onConfirm: () => void
    onCancel: () => void
}) {
    const t = useTranslations('org')
    const confirmRef = useRef<HTMLButtonElement>(null)
    useEffect(() => {
        confirmRef.current?.focus()
    }, [])
    return (
        <Group gap="xs" wrap="wrap">
            <Text size="sm" role="status">
                {text}
            </Text>
            {/* Focus moves here, so the button that opened it is not lost from under a keyboard and the prompt is read. */}
            <Button
                size="xs"
                color="red"
                loading={busy}
                onClick={onConfirm}
                ref={confirmRef}
                data-testid="confirm-action"
                {...parts.button('danger')}
            >
                {t('confirm')}
            </Button>
            <Button
                size="xs"
                variant="default"
                disabled={busy}
                onClick={onCancel}
                data-testid="cancel-action"
                {...parts.button('secondary')}
            >
                {t('cancel')}
            </Button>
        </Group>
    )
}

/** `OrgScreen`'s props: its own, and the layout keys (`ScreenLayout`) with `headingId`. */
export interface OrgScreenProps extends ScreenLayoutProps {
    orgName: string
    members: OrgMember[]
    roles: string[]
    canManage: boolean
    onInvite: (invite: { email: string; role: string }) => Promise<void>
    /** Already-localized failure message from the caller (e.g. duplicate invite) — see org-glue. */
    error?: string | null
    /** Admin-only extra cards rendered after the screen's own, inside its root (e.g. webhook endpoints). */
    children?: ReactNode
    /** Who is looking: their user id and role in this team. Row controls need it. */
    viewer?: { id: string; role: string }
    /** Change an active member's role. The screen offers `roles`, plus the member's current role so it still shows. */
    onChangeRole?: (memberId: string, role: string) => Promise<void>
    /** Remove an active member, after an inline confirmation. */
    onRemove?: (memberId: string) => Promise<void>
    /** Revoke a pending invitation, after an inline confirmation. */
    onRevoke?: (inviteId: string) => Promise<void>
    /** Rename the team. Shows a "Team name" card, prefilled with `orgName`, when given. */
    onRename?: (name: string) => Promise<void>
    /** Already-localized failure from the caller for the row actions (a 409 last-admin, say). */
    memberError?: string | null
    /** Already-localized failure from the caller for the rename. */
    renameError?: string | null
}

/**
 * Lean take on Clerk's OrganizationProfile (ADR-0003): an active-members section and a separate
 * pending-invitations section, plus the invite flow (exercises auth + email + db ports together).
 */
export function OrgScreen({
    orgName,
    members,
    roles,
    canManage,
    onInvite,
    error,
    children,
    viewer,
    onChangeRole,
    onRemove,
    onRevoke,
    onRename,
    memberError,
    renameError,
    headingId,
    ...layout
}: OrgScreenProps) {
    const parts = useScreenParts(layout)
    const t = useTranslations('org')
    const [busy, setBusy] = useState(false)
    const [sentTo, setSentTo] = useState<string | null>(null)
    const form = useForm({
        initialValues: { email: '', role: roles.includes('member') ? 'member' : roles[0] },
        validate: { email: (value) => (/.+@.+\..+/.test(value) ? null : t('emailInvalid')) },
    })

    // The row actions in flight (`<kind>:<id>`), each its own, and the row asking for confirmation.
    const [working, setWorking] = useState<ReadonlySet<string>>(() => new Set())
    const [confirming, setConfirming] = useState<string | null>(null)
    const [newName, setNewName] = useState(orgName)
    const [renaming, setRenaming] = useState(false)
    const [renamed, setRenamed] = useState(false)

    const run = (key: string, action: () => Promise<void>) => {
        setWorking((prev) => new Set(prev).add(key))
        action()
            .catch(() => {
                // the caller surfaced the failure through `memberError`
            })
            .finally(() => {
                // Only this action's own marks: another row's action may still be running, or asking.
                setWorking((prev) => {
                    const next = new Set(prev)
                    next.delete(key)
                    return next
                })
                setConfirming((current) => (current === key ? null : current))
            })
    }

    /** Whether the viewer may act on this row at all (never their own, never above their rank). */
    const mayAct = (member: OrgMember) =>
        viewer !== undefined &&
        member.id !== viewer.id &&
        isRole(viewer.role) &&
        isRole(member.role) &&
        mayManageMemberWithRole(viewer.role, member.role)
    const activeControls = (member: OrgMember) =>
        mayAct(member) && (onChangeRole !== undefined || onRemove !== undefined)
    const pendingControls = (member: OrgMember) => mayAct(member) && onRevoke !== undefined

    const active = members.filter((m) => m.status === 'active')
    const pending = members.filter((m) => m.status === 'invited')
    const activeHasActions = active.some(activeControls)
    const pendingHasActions = pending.some(pendingControls)

    return (
        <ScreenRoot parts={parts} size="md">
            <Stack gap="lg">
                {headingId === undefined ? (
                    <Title order={1} {...parts.part('heading')}>
                        {t('title', { org: orgName })}
                    </Title>
                ) : null}

                <Card {...parts.card()}>
                    <Group justify="space-between" mb="sm">
                        <Title order={2} size="h3">
                            {t('membersHeading')}
                        </Title>
                        <Badge variant="default" radius="sm">
                            {active.length}
                        </Badge>
                    </Group>
                    <Table data-testid="member-table" verticalSpacing="sm" {...parts.part('table')}>
                        <Table.Thead>
                            <Table.Tr>
                                <Table.Th>{t('colName')}</Table.Th>
                                <Table.Th>{t('colEmail')}</Table.Th>
                                <Table.Th>{t('colRole')}</Table.Th>
                                {activeHasActions && <Table.Th>{t('colActions')}</Table.Th>}
                            </Table.Tr>
                        </Table.Thead>
                        <Table.Tbody>
                            {active.map((member) => {
                                const who = member.name ?? member.email
                                const key = `member:${member.id}`
                                const controls = activeControls(member)
                                const roleOptions = roles.includes(member.role) ? roles : [...roles, member.role]
                                return (
                                    <Table.Tr key={member.id} data-testid={`member-${member.email}`}>
                                        <Table.Td>
                                            {member.name ?? '—'}
                                            {viewer?.id === member.id && (
                                                <Text span size="sm" c="gray.7" ml={6}>
                                                    {t('you')}
                                                </Text>
                                            )}
                                        </Table.Td>
                                        <Table.Td>{member.email}</Table.Td>
                                        <Table.Td>
                                            {controls && onChangeRole ? (
                                                <Select
                                                    aria-label={t('roleFor', { name: who })}
                                                    data={roleOptions}
                                                    value={member.role}
                                                    w={140}
                                                    size="xs"
                                                    allowDeselect={false}
                                                    disabled={working.has(`role:${member.id}`)}
                                                    data-testid={`member-role-${member.email}`}
                                                    onChange={(value) => {
                                                        if (value && value !== member.role) {
                                                            run(`role:${member.id}`, () =>
                                                                onChangeRole(member.id, value),
                                                            )
                                                        }
                                                    }}
                                                />
                                            ) : (
                                                <RoleBadge role={member.role} />
                                            )}
                                        </Table.Td>
                                        {activeHasActions && (
                                            <Table.Td>
                                                {controls && onRemove ? (
                                                    confirming === key ? (
                                                        <Confirm
                                                            parts={parts}
                                                            text={t('removeConfirm', { name: who })}
                                                            busy={working.has(key)}
                                                            onConfirm={() => run(key, () => onRemove(member.id))}
                                                            onCancel={() => setConfirming(null)}
                                                        />
                                                    ) : (
                                                        <Button
                                                            size="xs"
                                                            variant="default"
                                                            aria-label={t('removeLabel', { name: who })}
                                                            onClick={() => setConfirming(key)}
                                                            data-testid={`member-remove-${member.email}`}
                                                            {...parts.button('secondary')}
                                                        >
                                                            {t('remove')}
                                                        </Button>
                                                    )
                                                ) : null}
                                            </Table.Td>
                                        )}
                                    </Table.Tr>
                                )
                            })}
                        </Table.Tbody>
                    </Table>
                    {memberError ? (
                        <Text mt="sm" c="red.8" size="sm" role="alert" data-testid="member-error">
                            {memberError}
                        </Text>
                    ) : null}
                </Card>

                {pending.length > 0 && (
                    <Card {...parts.card()}>
                        <Title order={2} size="h3" mb="sm">
                            {t('pendingHeading')}
                        </Title>
                        <Table data-testid="pending-table" verticalSpacing="sm" {...parts.part('table')}>
                            <Table.Thead>
                                <Table.Tr>
                                    <Table.Th>{t('colEmail')}</Table.Th>
                                    <Table.Th>{t('colRole')}</Table.Th>
                                    <Table.Th>{t('colStatus')}</Table.Th>
                                    {pendingHasActions && <Table.Th>{t('colActions')}</Table.Th>}
                                </Table.Tr>
                            </Table.Thead>
                            <Table.Tbody>
                                {pending.map((member) => {
                                    const key = `invite:${member.id}`
                                    return (
                                        <Table.Tr key={member.id} data-testid={`invite-${member.email}`}>
                                            <Table.Td>{member.email}</Table.Td>
                                            <Table.Td>
                                                <RoleBadge role={member.role} />
                                            </Table.Td>
                                            <Table.Td>
                                                <Badge variant="default" radius="sm">
                                                    {t('statusInvited')}
                                                </Badge>
                                            </Table.Td>
                                            {pendingHasActions && (
                                                <Table.Td>
                                                    {pendingControls(member) && onRevoke ? (
                                                        confirming === key ? (
                                                            <Confirm
                                                                parts={parts}
                                                                text={t('revokeConfirm', { email: member.email })}
                                                                busy={working.has(key)}
                                                                onConfirm={() => run(key, () => onRevoke(member.id))}
                                                                onCancel={() => setConfirming(null)}
                                                            />
                                                        ) : (
                                                            <Button
                                                                size="xs"
                                                                variant="default"
                                                                aria-label={t('revokeLabel', { email: member.email })}
                                                                onClick={() => setConfirming(key)}
                                                                data-testid={`invite-revoke-${member.email}`}
                                                                {...parts.button('secondary')}
                                                            >
                                                                {t('revoke')}
                                                            </Button>
                                                        )
                                                    ) : null}
                                                </Table.Td>
                                            )}
                                        </Table.Tr>
                                    )
                                })}
                            </Table.Tbody>
                        </Table>
                    </Card>
                )}

                {canManage && (
                    <Card {...parts.card()}>
                        <Title order={2} size="h3" mb="sm">
                            {t('inviteHeading')}
                        </Title>
                        <form
                            onSubmit={form.onSubmit((values) => {
                                setBusy(true)
                                setSentTo(null)
                                onInvite({ email: values.email, role: values.role ?? 'member' })
                                    .then(() => {
                                        setSentTo(values.email)
                                        form.reset()
                                    })
                                    .catch(() => {
                                        // the caller surfaced the failure through the `error` prop
                                    })
                                    .finally(() => setBusy(false))
                            })}
                        >
                            <Group align="end" gap="sm">
                                <TextInput
                                    label={t('emailLabel')}
                                    flex={1}
                                    data-testid="invite-email"
                                    {...form.getInputProps('email')}
                                />
                                <Select
                                    label={t('roleLabel')}
                                    data={roles}
                                    w={160}
                                    allowDeselect={false}
                                    data-testid="invite-role"
                                    {...form.getInputProps('role')}
                                />
                                <Button
                                    type="submit"
                                    loading={busy}
                                    data-testid="invite-submit"
                                    {...parts.button('primary')}
                                >
                                    {t('inviteButton')}
                                </Button>
                            </Group>
                            {sentTo ? (
                                <Text mt="sm" c="green.8" size="sm" data-testid="invite-sent">
                                    {t('inviteSent', { email: sentTo })}
                                </Text>
                            ) : null}
                            {error ? (
                                <Text mt="sm" c="red.8" size="sm" data-testid="invite-error">
                                    {error}
                                </Text>
                            ) : null}
                        </form>
                    </Card>
                )}

                {onRename && (
                    <Card {...parts.card()}>
                        <Title order={2} size="h3" mb="sm">
                            {t('renameHeading')}
                        </Title>
                        <form
                            onSubmit={(event) => {
                                event.preventDefault()
                                const value = newName.trim()
                                if (!value) return
                                setRenaming(true)
                                setRenamed(false)
                                onRename(value)
                                    .then(() => setRenamed(true))
                                    .catch(() => {
                                        // the caller surfaced the failure through `renameError`
                                    })
                                    .finally(() => setRenaming(false))
                            }}
                        >
                            <Group align="end" gap="sm">
                                <TextInput
                                    label={t('renameLabel')}
                                    flex={1}
                                    value={newName}
                                    onChange={(event) => setNewName(event.currentTarget.value)}
                                    data-testid="rename-input"
                                />
                                <Button
                                    type="submit"
                                    loading={renaming}
                                    data-testid="rename-submit"
                                    {...parts.button('primary')}
                                >
                                    {t('renameButton')}
                                </Button>
                            </Group>
                            {renamed && !renameError ? (
                                <Text mt="sm" c="green.8" size="sm" data-testid="rename-saved">
                                    {t('renameSaved')}
                                </Text>
                            ) : null}
                            {renameError ? (
                                <Text mt="sm" c="red.8" size="sm" role="alert" data-testid="rename-error">
                                    {renameError}
                                </Text>
                            ) : null}
                        </form>
                    </Card>
                )}

                {children}
            </Stack>
        </ScreenRoot>
    )
}
