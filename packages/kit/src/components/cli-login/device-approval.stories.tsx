import { Stack } from '@mantine/core'
import { DeviceApproval } from './device-approval'

const found = { label: 'my laptop', requestedAt: new Date(Date.now() - 120_000).toISOString() }

const frame = (
    onLookUp: () => Promise<typeof found | null>,
    onDecide: () => Promise<boolean> = () => Promise.resolve(true),
) => (
    <Stack maw={560} p="md">
        <DeviceApproval team="depot" onLookUp={onLookUp} onDecide={onDecide} />
    </Stack>
)

/** Type any code to reach the confirmation. */
export const DeviceReady = () => frame(() => Promise.resolve(found))

/** Every code is unknown: the error shows. */
export const DeviceUnknownCode = () => frame(() => Promise.resolve(null))

/** Every look-up is rate limited. */
export const DeviceTooMany = () => frame(() => Promise.reject(new Error('too-many')))
