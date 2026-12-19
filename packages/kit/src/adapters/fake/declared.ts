import { declaredPorts, type DeclaredPorts } from '../../core/app-ports'
import type { EmailPort } from '../../ports/email'
import type { LlmPort } from '../../ports/llm'
import type { StoragePort } from '../../ports/storage'
import { absentPorts } from '../absent'
import { fakeEmail } from './email'
import { fakeLlm } from './llm'
import { fakeStorage } from './storage'

/**
 * The absent ports of a simulated world: as a deployment's (../real/absent.ts), with a message that names the app's
 * declaration, which is what a developer changes, rather than a deployment's switch.
 */
export const simulatedAbsent = absentPorts(
    (port) =>
        `the ${port} port is absent: the app declares ports.${port} 'none' (config/ports.ts, which its params and its ` +
        `identity seam's \`ports\` hold), so its simulated world leaves the port out as its deployment will. To use it, ` +
        `declare a choice for ${port} there, and give the deployment its settings (SSSB's guide, topic ` +
        `\`vendors-and-environment\`).`,
)

/**
 * The storage, email and model a simulated world serves, as the app declares them: the fake, or the absent port where
 * the app declares it `none`. What in the simulated world hands a port on reads it here (the registry,
 * ../simulated-ports.ts; the job runner's handler context and notification deps, ./jobs.ts; the conformance suite's
 * preset replay), so none of them serves what the deployment will not. The seeder is the exception (./db.ts says why).
 * The jobs port is ../simulated-ports.ts's, since the fake runner imports this module.
 */
export function declaredFakes(declared: DeclaredPorts = declaredPorts()): {
    storage: StoragePort
    storageInUse: StoragePort | null
    llm: LlmPort
    email: EmailPort
} {
    const storage = declared.storage === 'none' ? simulatedAbsent.storage : fakeStorage
    return {
        storage,
        storageInUse: declared.storage === 'none' ? null : storage,
        llm: declared.llm === 'none' ? simulatedAbsent.llm : fakeLlm,
        email: declared.email === 'none' ? simulatedAbsent.email : fakeEmail,
    }
}
