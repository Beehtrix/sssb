import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { embeddedServerLog, SERVER_LOG_TAIL, startContractServer } from './contract-postgres'

// A stand-in for embedded-postgres whose start fails after logging, so no server is started: what it was handed and
// what the contract server makes of its log is all this file looks at.
const embedded = vi.hoisted(() => ({ options: undefined as { onLog?: (message: string) => void } | undefined }))
vi.mock('embedded-postgres', () => ({
    default: class {
        constructor(options: { onLog?: (message: string) => void }) {
            embedded.options = options
        }
        initialise() {
            for (let n = 1; n <= SERVER_LOG_TAIL + 5; n++) this.options().onLog?.(`line ${n}\n`)
            return Promise.resolve()
        }
        start() {
            this.options().onLog?.('FATAL:  could not bind IPv4 address\n')
            return Promise.reject(new Error('postgres exited with code 1'))
        }
        stop() {
            return Promise.resolve()
        }
        private options() {
            return embedded.options ?? {}
        }
    },
}))

describe('the embedded server log', () => {
    let log: ReturnType<typeof vi.spyOn>
    beforeEach(() => {
        log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
        vi.stubEnv('CONTRACT_DATABASE_URL', '')
    })
    afterEach(() => {
        vi.unstubAllEnvs()
        vi.restoreAllMocks()
    })

    it('is quiet by default, and keeps the last lines of each chunk it is handed', () => {
        const server = embeddedServerLog(false, 3)
        server.onLog('one\ntwo\n\n')
        server.onLog('three\nfour\n')
        expect(log).not.toHaveBeenCalled()
        expect(server.tail()).toBe('two\nthree\nfour')
    })

    it('echoes every message when asked to', () => {
        const server = embeddedServerLog(true)
        server.onLog('LOG:  database system is ready to accept connections\n')
        expect(log).toHaveBeenCalledWith('LOG:  database system is ready to accept connections\n')
    })

    it('hands embedded-postgres its own onLog, prints none of it, and puts the tail in the error of a failed start', async () => {
        const failed = await startContractServer('quiet', { port: 54_329 }).catch((error: unknown) => error)
        expect(log).not.toHaveBeenCalled()
        expect(failed).toBeInstanceOf(Error)
        const message = (failed as Error).message
        expect(message).toContain("the contract suite's embedded Postgres (port 54329) did not start")
        expect(message).toContain('FATAL:  could not bind IPv4 address')
        expect(message).not.toContain('line 6\n')
        expect(message.split('\n').filter((line) => line.startsWith('line '))).toHaveLength(SERVER_LOG_TAIL - 1)
        expect((failed as Error).cause).toEqual(new Error('postgres exited with code 1'))
    })

    it('echoes the server log under SSSB_CONTRACT_PG_LOG=1', async () => {
        vi.stubEnv('SSSB_CONTRACT_PG_LOG', '1')
        await startContractServer('echo', { port: 54_329 }).catch(() => undefined)
        expect(log).toHaveBeenCalledWith('FATAL:  could not bind IPv4 address\n')
    })
})
