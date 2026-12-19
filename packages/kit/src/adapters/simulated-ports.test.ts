import { describe, expect, it } from 'vitest'
import { parseAppPorts } from '../core/app-ports'
import { fakeEmail } from './fake/email'
import { fakeJobs } from './fake/jobs'
import { fakeLlm } from './fake/llm'
import { fakeStorage } from './fake/storage'
import { simulatedPorts } from './simulated-ports'

const nameOf = (thrown: unknown) => (thrown instanceof Error ? thrown.name : thrown)

describe('simulatedPorts', () => {
    it('serves every port by its fake where the app declares it in use', () => {
        const ports = simulatedPorts(parseAppPorts(undefined, 'test'))
        expect(ports).toEqual({
            storage: fakeStorage,
            storageInUse: fakeStorage,
            llm: fakeLlm,
            email: fakeEmail,
            jobs: fakeJobs,
        })
    })

    it('leaves out each port the app declares none, as the deployment does, naming the declaration', async () => {
        const ports = simulatedPorts(
            parseAppPorts({ storage: 'none', llm: 'none', email: 'none', jobs: 'none' }, 'test'),
        )
        expect(ports.storageInUse).toBeNull()
        const calls = {
            storage: () => ports.storage.head('k'),
            llm: () => ports.llm.complete({ purpose: 'p', messages: [] }),
            email: () => ports.email.send({ to: 'a@example.test', subject: 's', html: '', text: '' }),
            jobs: () => ports.jobs.start({} as never),
        }
        for (const [port, call] of Object.entries(calls)) {
            const thrown = await call().then(
                () => undefined,
                (error: unknown) => error,
            )
            expect(nameOf(thrown), port).toBe('AbsentPortError')
            expect((thrown as Error).message, port).toContain(`declares ports.${port} 'none'`)
        }
        // Thrown when called, before anything streams, as the deployment's absent port does.
        expect(() => ports.llm.stream({ purpose: 'p', messages: [] })).toThrow(/declares ports.llm 'none'/)
    })

    it('leaves the other ports their fakes when only storage is none (the starter)', () => {
        const ports = simulatedPorts(parseAppPorts({ storage: 'none' }, 'test'))
        expect(ports.storageInUse).toBeNull()
        expect(ports.storage).not.toBe(fakeStorage)
        expect(ports.llm).toBe(fakeLlm)
        expect(ports.email).toBe(fakeEmail)
        expect(ports.jobs).toBe(fakeJobs)
    })
})
