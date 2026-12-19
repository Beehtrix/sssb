import { absentPorts, AbsentPortError } from '../absent'
import { OPTIONAL_PORTS } from './optional-ports'

export { AbsentPortError }

/**
 * The ports a deployment declared unused (`<SWITCH>=none`, ./optional-ports.ts): each call throws an
 * {@link AbsentPortError} saying which switch to change and the cutover rows its settings belong to.
 */
const ports = absentPorts((port) => {
    const { variable } = OPTIONAL_PORTS[port]
    const rows = [...new Set(Object.values(OPTIONAL_PORTS[port].env).flatMap((env) => Object.values(env)))]
    return (
        `the ${port} port is absent: this deployment sets ${variable}=none, declaring that the app does not use ` +
        `it. To use it, set ${variable} and the settings it names (cutover row ${rows.join(', ')}).`
    )
})

export const absentLlm = ports.llm
export const absentEmail = ports.email
export const absentJobs = ports.jobs
export const absentStorage = ports.storage
