import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeTestTmpDir } from '../tmp-dir'

// The `sms-channel` check, over the fixture (which lists 'sms') with its seams swapped in: an app that delivers SMS has
// a server-only seam exporting `smsChannel`, read from the loaded module, or from its source when it cannot load.

const fixture = path.resolve(import.meta.dirname, '../../../test-fixture')
const NAME = 'the app delivers no SMS, or its server seam supplies the channel'

async function run(appDir = fixture): Promise<unknown> {
    const { smsChannel } = await import('./sms-channel')
    return smsChannel.tests[NAME]!({ appDir })
}

/** An app directory whose server seam's source is `source`. */
function appWithServerSeam(source: string): string {
    const dir = makeTestTmpDir('sms-channel-')
    mkdirSync(path.join(dir, 'src/app-config'), { recursive: true })
    writeFileSync(path.join(dir, 'src/app-config/server.ts'), source)
    return dir
}

/** A server seam that refuses to load under Vitest, as one that imports `server-only` does. */
function seamThatCannotLoad(): void {
    vi.doMock('@sssb/app-config/server', () => {
        throw new Error('This module cannot be imported from a Client Component module.')
    })
}

afterEach(() => {
    vi.doUnmock('@sssb/app-config/server')
    vi.doUnmock('@sssb/app-config/notifications')
    vi.resetModules()
})

describe('the sms-channel check', () => {
    it("passes the fixture, which lists 'sms' and exports smsChannel", async () => {
        const { notificationChannels } = await import('@sssb/app-config/notifications')
        expect(notificationChannels).toContain('sms')
        await expect(Promise.resolve(run())).resolves.toBeUndefined()
    })

    it('fails an app that lists sms and whose loaded server seam exports no function as smsChannel', async () => {
        for (const smsChannel of [undefined, 'twilio', {}]) {
            vi.resetModules()
            vi.doMock('@sssb/app-config/server', () => ({ smsChannel }))
            await expect(Promise.resolve(run()), String(smsChannel)).rejects.toThrow(/exports no smsChannel/)
        }
    })

    it('reads a server seam that cannot load from its source: an export of smsChannel passes, none fails', async () => {
        seamThatCannotLoad()
        const exported = appWithServerSeam("export { smsChannel } from '../adapters/index'\n")
        await expect(Promise.resolve(run(exported))).resolves.toBeUndefined()
        const named = appWithServerSeam(
            "import { twilioChannel } from '../adapters/index'\nexport const smsChannel = twilioChannel\n",
        )
        await expect(Promise.resolve(run(named))).resolves.toBeUndefined()
        const declared = appWithServerSeam('export async function smsChannel() {}\n')
        await expect(Promise.resolve(run(declared))).resolves.toBeUndefined()
        // None of these says the seam exports a channel: a comment, a type, a re-export of everything, a destructured
        // binding, a `let` that may be unset, and the CommonJS forms.
        for (const source of [
            '// smsChannel: none yet\nexport const appContext = {}\n',
            "export type { smsChannel } from '../adapters/index'\n",
            "export { type smsChannel } from '../adapters/index'\n",
            "export * from '../adapters/index'\n",
            "import { registry } from '../adapters/index'\nexport const { smsChannel } = registry\n",
            'export let smsChannel\n',
            'exports.smsChannel = () => {}\n',
        ]) {
            await expect(Promise.resolve(run(appWithServerSeam(source))), source).rejects.toThrow(
                /exports no smsChannel/,
            )
        }
    })

    it('passes an app that delivers no SMS, whatever its server seam says', async () => {
        vi.doMock('@sssb/app-config/notifications', async (original) => ({
            ...(await original<Record<string, unknown>>()),
            notificationChannels: ['in_app', 'email'],
        }))
        vi.doMock('@sssb/app-config/server', () => ({ smsChannel: undefined }))
        await expect(Promise.resolve(run())).resolves.toBeUndefined()
    })
})
