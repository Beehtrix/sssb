// @ts-check
// SssbApp's migrate-before-server step, where the stack ships the server's code (`serverCode`): the onEvent handler of
// a custom resource (`custom_resources.Provider`) that invokes the Migrator's published version and fails when the
// Migrator fails. The resource names that version, so CloudFormation updates it, and this runs, whenever the
// Migrator's code changed; the server's update waits for it (../../sssb-app.js), so migrations run before the code that
// needs them takes traffic.
//
// A rollback is an update back to the OLD version: the database has already run the newer Migrator's migrations, and
// an older bundle refuses a database ahead of it ("previously executed migration ... is missing"), which would leave
// the stack stuck in UPDATE_ROLLBACK_FAILED. So an update to a lower version, and a delete, run nothing. The AWS SDK
// is the one the Node.js runtime includes, loaded when the handler runs.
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

/**
 * Whether the event asks for the Migrator to run: a create, or an update to a version no lower than the one before.
 * @param {{ RequestType?: string, ResourceProperties?: { HandlerArn?: unknown }, OldResourceProperties?: { HandlerArn?: unknown } }} event
 */
export function shouldMigrate(event) {
    if (event.RequestType === 'Delete') return false
    if (event.RequestType === 'Update') {
        const now = versionOf(event.ResourceProperties?.HandlerArn)
        const was = versionOf(event.OldResourceProperties?.HandlerArn)
        if (now < was) return false
    }
    return true
}

/** @param {string} name */
const runtimeSdk = async (name) => createRequire(import.meta.url)(name)

/**
 * @param {{ RequestType?: string, PhysicalResourceId?: string, ResourceProperties?: { HandlerArn?: unknown }, OldResourceProperties?: { HandlerArn?: unknown } }} event
 * @param {{ sdk?: (name: string) => Promise<any> }} [options]
 */
export async function onEvent(event, { sdk = runtimeSdk } = {}) {
    if (!shouldMigrate(event)) return { PhysicalResourceId: event.PhysicalResourceId ?? PHYSICAL_ID }
    const { LambdaClient, InvokeCommand } = await sdk('@aws-sdk/client-lambda')
    const result = await new LambdaClient({}).send(
        new InvokeCommand({
            FunctionName: String(event.ResourceProperties?.HandlerArn),
            InvocationType: 'RequestResponse',
            Payload: new TextEncoder().encode('{}'),
        }),
    )
    const text = result.Payload ? new TextDecoder().decode(result.Payload) : ''
    if (result.FunctionError) throw new Error(`the Migrator failed (${result.FunctionError}): ${text}`)
    return { PhysicalResourceId: PHYSICAL_ID }
}
