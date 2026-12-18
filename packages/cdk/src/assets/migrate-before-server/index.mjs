// @ts-check
// SssbApp's migrate-before-server step, where the stack ships the server's code (`serverCode`): the onEvent handler of
// a custom resource (`custom_resources.Provider`) that invokes the Migrator's published version and fails when the
// Migrator fails. The resource names that version, so CloudFormation updates it, and this runs, whenever the
// Migrator's code changed; the server's update waits for it (../../sssb-app.js), so migrations run before the code that
// needs them takes traffic.
//
// A rollback is an update back to the OLD version: the database has already run the newer Migrator's migrations, and
// an older bundle refuses a database ahead of it ("previously executed migration ... is missing"), which would leave
// the stack stuck in UPDATE_ROLLBACK_FAILED. So nothing runs while the stack rolls back (its status, read from
// CloudFormation), nor on an update to a lower version of the same function (where the status cannot be read), nor on
// a delete. The AWS SDK is the one the Node.js runtime includes, loaded when the handler runs.
import { createRequire } from 'node:module'
import { TextDecoder, TextEncoder } from 'node:util'

/** The resource's physical id: one, stable, so no update replaces it. */
export const PHYSICAL_ID = 'sssb-migrate-before-server'

/**
 * The version number at the end of a Lambda version's ARN (`arn:aws:lambda:…:function:Migrator:7` → 7), or NaN.
 * @param {unknown} arn
 */
export function versionOf(arn) {
    const last =
        String(arn ?? '')
            .split(':')
            .pop() ?? ''
    return /^\d+$/.test(last) ? Number(last) : Number.NaN
}

/** The function an ARN names, without its version (`…:function:Migrator:7` → `…:function:Migrator`). */
const functionOf = (/** @type {unknown} */ arn) => String(arn ?? '').replace(/:\d+$/, '')

/**
 * Whether the event asks for the Migrator to run, from the event alone: a create, or an update unless it goes to a lower
 * version of the same function (a rollback). A replaced Migrator's versions start again at 1, so versions of two
 * functions are not compared.
 * @param {{ RequestType?: string, ResourceProperties?: { HandlerArn?: unknown }, OldResourceProperties?: { HandlerArn?: unknown } }} event
 */
export function shouldMigrate(event) {
    if (event.RequestType === 'Delete') return false
    if (event.RequestType === 'Update') {
        const now = event.ResourceProperties?.HandlerArn
        const was = event.OldResourceProperties?.HandlerArn
        if (functionOf(now) === functionOf(was) && versionOf(now) < versionOf(was)) return false
    }
    return true
}

/**
 * Whether the stack is rolling back, by its status (`UPDATE_ROLLBACK_IN_PROGRESS`, …); `undefined` when it cannot be
 * read.
 * @param {string | undefined} stackId
 * @param {(name: string) => Promise<any>} sdk
 */
async function rollingBack(stackId, sdk) {
    if (!stackId) return undefined
    try {
        const { CloudFormationClient, DescribeStacksCommand } = await sdk('@aws-sdk/client-cloudformation')
        const answer = await new CloudFormationClient({}).send(new DescribeStacksCommand({ StackName: stackId }))
        const status = answer?.Stacks?.[0]?.StackStatus
        return typeof status === 'string' ? status.includes('ROLLBACK') : undefined
    } catch {
        return undefined
    }
}

/**
 * The Migrator's failure, as a deploy's reason may hold it: its error type and message, never its stack trace, since a
 * custom resource's whole response must fit CloudFormation's 4 KB.
 * @param {string} text the Migrator's response payload
 */
export function failureOf(text) {
    try {
        const { errorType, errorMessage } = JSON.parse(text)
        return `${String(errorType ?? 'Error')}: ${String(errorMessage ?? '')}`.slice(0, 1000)
    } catch {
        return text.slice(0, 1000)
    }
}

/** @param {string} name */
const runtimeSdk = async (name) => createRequire(import.meta.url)(name)

/**
 * @param {{ RequestType?: string, StackId?: string, PhysicalResourceId?: string, ResourceProperties?: { HandlerArn?: unknown }, OldResourceProperties?: { HandlerArn?: unknown } }} event
 * @param {{ sdk?: (name: string) => Promise<any> }} [options]
 */
export async function onEvent(event, { sdk = runtimeSdk } = {}) {
    const skip = { PhysicalResourceId: event.PhysicalResourceId ?? PHYSICAL_ID }
    if (!shouldMigrate(event)) return skip
    if (event.RequestType === 'Update' && (await rollingBack(event.StackId, sdk)) === true) return skip
    const { LambdaClient, InvokeCommand } = await sdk('@aws-sdk/client-lambda')
    const result = await new LambdaClient({}).send(
        new InvokeCommand({
            FunctionName: String(event.ResourceProperties?.HandlerArn),
            InvocationType: 'RequestResponse',
            Payload: new TextEncoder().encode('{}'),
        }),
    )
    const text = result.Payload ? new TextDecoder().decode(result.Payload) : ''
    if (result.FunctionError) throw new Error(`the Migrator failed (${result.FunctionError}): ${failureOf(text)}`)
    return { PhysicalResourceId: PHYSICAL_ID }
}
