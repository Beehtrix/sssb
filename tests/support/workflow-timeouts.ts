import { parse as parseYaml } from 'yaml'

/**
 * The jobs of a workflow that run steps and set no positive whole `timeout-minutes` (safeinsights/sssb#981). A job that
 * calls a reusable workflow (`uses:`) cannot take one, so it is spared.
 */
export function jobsWithoutTimeout(text: string): string[] {
    const workflow = parseYaml(text) as { jobs: Record<string, { uses?: string; 'timeout-minutes'?: unknown }> }
    return Object.entries(workflow.jobs)
        .filter(([, job]) => job.uses === undefined)
        .filter(([, job]) => !isTimeout(job['timeout-minutes']))
        .map(([name]) => name)
}

/** A positive whole number of minutes, or an expression GitHub resolves to one (`${{ inputs.timeout }}`). */
function isTimeout(value: unknown): boolean {
    if (typeof value === 'string') return /^\$\{\{.+\}\}$/.test(value.trim())
    return Number.isInteger(value) && (value as number) > 0
}
