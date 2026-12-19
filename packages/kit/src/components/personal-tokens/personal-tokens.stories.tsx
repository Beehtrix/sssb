import { Stack } from '@mantine/core'
import type { PersonalTokenRow } from '../../db/personal-tokens'
import { PersonalTokensSection } from './personal-tokens-section'

const row = (id: string, more: Partial<PersonalTokenRow> = {}): PersonalTokenRow => ({
    id,
    orgId: 'org-1',
    teamName: 'Harbor team',
    label: `Laptop ${id}`,
    createdAt: '2026-12-01T09:00:00Z',
    expiresAt: '2027-03-01T09:00:00Z',
    lastUsedAt: '2026-12-10T09:00:00Z',
    revokedAt: null,
    revokedReason: null,
    ...more,
})

const frame = (
    tokens: PersonalTokenRow[],
    onMint: () => Promise<string> = () => Promise.resolve('sssb_example_token'),
) => (
    <Stack maw={880} p="md">
        <PersonalTokensSection tokens={tokens} onMint={onMint} onRevoke={() => Promise.resolve()} />
    </Stack>
)

/** No tokens yet. */
export const PersonalTokensEmpty = () => frame([])

/** An active token, an expired one and two revoked ones. */
export const PersonalTokensMixed = () =>
    frame([
        row('1'),
        row('2', { expiresAt: '2026-11-01T09:00:00Z', lastUsedAt: null }),
        row('3', { revokedAt: '2026-12-05T09:00:00Z', revokedReason: 'owner' }),
        row('4', { expiresAt: null, revokedAt: '2026-12-06T09:00:00Z', revokedReason: 'standing' }),
    ])

/** A mint the server refuses: the specific message shows. */
export const PersonalTokensTooMany = () => frame([row('1')], () => Promise.reject(new Error('too-many')))
