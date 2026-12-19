import { Stack } from '@mantine/core'
import { CliLoginApproval } from './cli-login-approval'

const query = (more: Record<string, string> = {}) =>
    `?${new URLSearchParams({
        redirect_uri: 'http://127.0.0.1:53682/callback',
        code_challenge: 'A'.repeat(43),
        code_challenge_method: 'S256',
        state: 'st4te',
        label: 'my laptop',
        ...more,
    }).toString()}`

const frame = (search: string, onApprove: () => Promise<string> = () => Promise.resolve('#approved')) => (
    <Stack maw={560} p="md">
        <CliLoginApproval search={search} team="depot" onApprove={onApprove} navigate={() => undefined} />
    </Stack>
)

/** A request from a tool, ready to approve. */
export const CliLoginReady = () => frame(query())

/** An approval the server refuses: the specific message shows. */
export const CliLoginErasing = () => frame(query(), () => Promise.reject(new Error('erasing')))

/** A request that is not a loopback redirect: nothing to press. */
export const CliLoginInvalidRedirect = () => frame(query({ redirect_uri: 'https://evil.test/cb' }))

/** A loopback redirect with a request the tool got wrong: it can be sent back. */
export const CliLoginInvalidRequest = () => frame(query({ code_challenge_method: 'plain' }))
