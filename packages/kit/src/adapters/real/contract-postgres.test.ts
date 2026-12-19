import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { embeddedServerLog, SERVER_LOG_TAIL, startContractServer } from './contract-postgres'

// A stand-in for embedded-postgres, so no server is started: what it was handed and what the contract server makes of
// its log is all this file looks at. `start` fails after logging, or starts a "server" (an emitter, where
// embedded-postgres keeps its child process) that the test can make exit.
const embedded = vi.hoisted(() => ({
    options: undefined as { onLog?: (message: string) => void } | undefined,
    process: undefined as { emit(event: 'exit', code: number | null, signal: string | null): boolean } | undefined,
    startFails: true,
    startLogs: true,
}))
vi.mock('embedded-postgres', () => ({
    default: class {
        process: EventEmitter | undefined
        constructor(options: { onLog?: (message: string) => void }) {
            embedded.options = options
        }
        initialise() {
            if (embedded.startLogs) for (let n = 1; n <= SERVER_LOG_TAIL + 5; n++) this.log(`line ${n}\n`)
            return Promise.resolve()
        }
        start() {
            if (!embedded.startLogs) return Promise.reject(new Error('cannot find package @embedded-postgres/x'))
            this.log('FATAL:  could not bind IPv4 address\n')
            if (embedded.startFails) return Promise.reject(new Error('postgres exited with code 1'))
            this.process = new EventEmitter()
            embedded.process = this.process
            return Promise.resolve()
        }
        stop() {
            this.process?.emit('exit', 0, null)
            return Promise.resolve()
        }
        private log(message: string) {
            embedded.options?.onLog?.(message)
        }
    },
}))

describe('the embedded server log', () => {
    let log: ReturnType<typeof vi.spyOn>
    let error: ReturnType<typeof vi.spyOn>
    beforeEach(() => {
        log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
        error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
        vi.stubEnv('CONTRACT_DATABASE_URL', '')
        vi.stubEnv('SSSB_CONTRACT_PG_LOG', '')
        Object.assign(embedded, { startFails: true, startLogs: true })
    })
    afterEach(() => {
        vi.unstubAllEnvs()
        vi.restoreAllMocks()
    })

    it('is quiet by default, and keeps the last lines, whole, across the chunks it is handed', () => {
        const server = embeddedServerLog(false, 3)
        server.onLog('one\ntwo\n\n')
        server.onLog('three\nfo')
        expect(server.tail()).toBe('one\ntwo\nthree\nfo')
        server.onLog('ur\nfive\n')
        expect(log).not.toHaveBeenCalled()
        expect(server.tail()).toBe('three\nfour\nfive')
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
        expect(message).toContain(
            "the contract suite's embedded Postgres (port 54329) did not start (postgres exited with code 1); the last of its log:",
        )
        expect(message).toContain('FATAL:  could not bind IPv4 address')
        expect(message).not.toContain('line 6\n')
        expect(message.split('\n').filter((line) => line.startsWith('line '))).toHaveLength(SERVER_LOG_TAIL - 1)
        expect((failed as Error).cause).toEqual(new Error('postgres exited with code 1'))
    })

    it('names the cause of a start that fails before the server logs anything', async () => {
        embedded.startLogs = false
        const failed = await startContractServer('nothing', { port: 54_329 }).catch((error: unknown) => error)
        expect((failed as Error).message).toBe(
            "the contract suite's embedded Postgres (port 54329) did not start (cannot find package @embedded-postgres/x); it logged nothing",
        )
    })

    it('prints the tail when the server exits before the suite stops it, and nothing when the suite stops it', async () => {
        embedded.startFails = false
        const crashing = await startContractServer('crash', { port: 54_329 })
        embedded.process?.emit('exit', null, 'SIGKILL')
        expect(log).not.toHaveBeenCalled()
        expect(error).toHaveBeenCalledOnce()
        expect(String(error.mock.calls[0]?.[0])).toContain(
            "the contract suite's embedded Postgres (port 54329) exited before the suite stopped it (code null, signal SIGKILL); the last of its log:",
        )
        expect(String(error.mock.calls[0]?.[0])).toContain('FATAL:  could not bind IPv4 address')
        await crashing.stop()

        error.mockClear()
        const stopped = await startContractServer('stopped', { port: 54_329 })
        await stopped.stop()
        expect(error).not.toHaveBeenCalled()
    })

    it('echoes the server log under SSSB_CONTRACT_PG_LOG=1', async () => {
        vi.stubEnv('SSSB_CONTRACT_PG_LOG', '1')
        await startContractServer('echo', { port: 54_329 }).catch(() => undefined)
        expect(log).toHaveBeenCalledWith('FATAL:  could not bind IPv4 address\n')
    })
})
