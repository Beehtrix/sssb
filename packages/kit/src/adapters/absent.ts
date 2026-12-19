import type { EmailPort } from '../ports/email'
import type { JobsPort } from '../ports/jobs'
import type { LlmPort } from '../ports/llm'
import type { StoragePort } from '../ports/storage'

/** The optional ports a deployment, or the simulated world after it, may leave absent. */
export type AbsentablePort = 'llm' | 'email' | 'jobs' | 'storage'

/**
 * A call through a port the app does not use: its deployment sets the port's switch to `none` (./real/absent.ts), or
 * the app declares it `none` and runs a simulated world (./simulated-ports.ts), which leaves it out as the deployment
 * will. Thrown at the call, never at boot: the app boots without the port, and only code that reaches for it fails,
 * saying what to change (the framework's deferred mail catches it and logs it: ../server-lib/defer.ts). Not one of the
 * port errors routes map (`withPortErrors`), so a route that reaches it answers 500. Code that tells it apart reads
 * `error.name`, so one class serves both modes.
 */
export class AbsentPortError extends Error {
    readonly port: AbsentablePort
    constructor(port: AbsentablePort, message: string) {
        super(message)
        this.name = 'AbsentPortError'
        this.port = port
    }
}

/** The absent ports, each method throwing {@link AbsentPortError} with `messageFor`'s message for its port. */
export function absentPorts(messageFor: (port: AbsentablePort) => string): {
    llm: LlmPort
    email: EmailPort
    jobs: JobsPort
    storage: StoragePort
} {
    const absent = (port: AbsentablePort): never => {
        throw new AbsentPortError(port, messageFor(port))
    }
    return {
        llm: {
            complete: async () => absent('llm'),
            // Throws when called, not when iterated: the caller learns at once, before it streams anything to a client.
            stream: () => absent('llm'),
            runToolLoop: async () => absent('llm'),
        },
        email: { send: async () => absent('email') },
        jobs: { start: async () => absent('jobs') },
        // Every method throws: an app that stores nothing never calls it, and one that does learns what to change.
        storage: {
            put: async () => absent('storage'),
            get: async () => absent('storage'),
            getSignedDownloadUrl: async () => absent('storage'),
            createUploadTarget: async () => absent('storage'),
            list: async () => absent('storage'),
            delete: async () => absent('storage'),
            copy: async () => absent('storage'),
            head: async () => absent('storage'),
        },
    }
}
