import { declaredPorts, type DeclaredPorts } from '../core/app-ports'
import type { EmailPort } from '../ports/email'
import type { JobsPort } from '../ports/jobs'
import type { LlmPort } from '../ports/llm'
import type { StoragePort } from '../ports/storage'
import { absentPorts } from './absent'
import { fakeEmail } from './fake/email'
import { fakeJobs } from './fake/jobs'
import { fakeLlm } from './fake/llm'
import { fakeStorage } from './fake/storage'

/** The optional ports a simulated world serves: the registry's (./index.ts) when it runs no real adapters. */
export interface SimulatedPorts {
    storage: StoragePort
    /** `storage`, or null where the app declared storage `none`: the registry's `storageInUse`. */
    storageInUse: StoragePort | null
    llm: LlmPort
    email: EmailPort
    jobs: JobsPort
}

/**
 * The absent ports of a simulated world: as a deployment's (./real/absent.ts), with a message that names the app's
 * declaration, which is what a developer changes, rather than a deployment's switch.
 */
const absent = absentPorts(
    (port) =>
        `the ${port} port is absent: the app declares ports.${port} 'none' (config/params.ts, through the identity ` +
        `seam's \`ports\`), so its simulated world leaves the port out as its deployment will. To use it, declare a ` +
        `choice for ${port} there, and give the deployment its settings (SSSB's guide, topic \`vendors-and-environment\`).`,
)

/**
 * The simulated world's optional ports, as the app declares them (`declared`, the identity seam's `ports` by default:
 * `@sssb/kit/core/app-ports`). A port declared `none` is absent, as a deployment's is, so `pnpm dev`, the e2e builds and
 * a hosted demo offer nothing the deployment will not: a storage-`none` app has no `storageInUse`, so no erasure log,
 * no copy of a person's data and no token restore guard, and mail, a model call or a job through an absent port
 * throws. Every other port is served by its fake. (Inbound email has no port here: its switch only decides whether
 * a deployment's webhook verifies, and the Simulator delivers to the handler directly.)
 */
export function simulatedPorts(declared: DeclaredPorts = declaredPorts()): SimulatedPorts {
    const storage = declared.storage === 'none' ? absent.storage : fakeStorage
    return {
        storage,
        storageInUse: declared.storage === 'none' ? null : storage,
        llm: declared.llm === 'none' ? absent.llm : fakeLlm,
        email: declared.email === 'none' ? absent.email : fakeEmail,
        jobs: declared.jobs === 'none' ? absent.jobs : fakeJobs,
    }
}
