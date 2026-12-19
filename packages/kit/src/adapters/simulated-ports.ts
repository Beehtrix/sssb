import { declaredPorts, type DeclaredPorts } from '../core/app-ports'
import type { EmailPort } from '../ports/email'
import type { JobsPort } from '../ports/jobs'
import type { LlmPort } from '../ports/llm'
import type { StoragePort } from '../ports/storage'
import { declaredFakes, simulatedAbsent } from './fake/declared'
import { fakeJobs } from './fake/jobs'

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
 * The simulated world's optional ports, as the app declares them (`declared`, the identity seam's `ports` by default:
 * `@sssb/kit/core/app-ports`). A port declared `none` is absent, as a deployment's is, so `pnpm dev`, the e2e builds and
 * a hosted demo serve no port the deployment leaves out: a storage-`none` app has no `storageInUse`, so no erasure log,
 * no copy of a person's data and no token restore guard, and mail, a model call or a job through an absent port
 * throws. Every other port is served by its fake. (Inbound email has no port here: its switch only decides whether
 * a deployment's webhook verifies, and the Simulator hands a composed message to intake directly, safeinsights/sssb#1070.)
 */
export function simulatedPorts(declared: DeclaredPorts = declaredPorts()): SimulatedPorts {
    return { ...declaredFakes(declared), jobs: declared.jobs === 'none' ? simulatedAbsent.jobs : fakeJobs }
}
