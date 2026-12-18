// @ts-check
import { TextEncoder } from 'node:util'
import { describe, expect, it } from 'vitest'
import { onEvent, PHYSICAL_ID, shouldMigrate, versionOf } from './assets/migrate-before-server/index.mjs'

const ARN = (/** @type {number} */ n) => `arn:aws:lambda:us-east-1:111111111111:function:app-Migrator-AbC:${n}`

/** A fake of the runtime's SDK: records each invoke, and answers as told. */
function fakeSdk(/** @type {{ FunctionError?: string, Payload?: Uint8Array }} */ answer = {}) {
    /** @type {any[]} */
    const invoked = []
    const sdk = async () => ({
        LambdaClient: class {
            /** @param {any} command */
            async send(command) {
                invoked.push(command.input)
                return answer
            }
        },
        InvokeCommand: class {
            /** @param {any} input */
            constructor(input) {
                this.input = input
            }
        },
    })
    return { sdk, invoked }
}

describe("the migrate-before-server step's handler", () => {
    it("reads a version's number from its ARN", () => {
        expect(versionOf(ARN(12))).toBe(12)
        expect(versionOf('arn:aws:lambda:us-east-1:1:function:x')).toBeNaN()
        expect(versionOf(undefined)).toBeNaN()
    })

    it('runs the Migrator on a create and on an update to a newer version, and waits for its answer', async () => {
        for (const event of [
            { RequestType: 'Create', ResourceProperties: { HandlerArn: ARN(1) } },
            {
                RequestType: 'Update',
                ResourceProperties: { HandlerArn: ARN(3) },
                OldResourceProperties: { HandlerArn: ARN(2) },
            },
        ]) {
            const { sdk, invoked } = fakeSdk()
            expect(await onEvent(event, { sdk })).toEqual({ PhysicalResourceId: PHYSICAL_ID })
            expect(invoked).toEqual([
                expect.objectContaining({
                    FunctionName: event.ResourceProperties.HandlerArn,
                    InvocationType: 'RequestResponse',
                }),
            ])
        }
    })

    it('runs nothing on a rollback to an older version, whose bundle refuses a database ahead of it, nor on a delete', async () => {
        const rollback = {
            RequestType: 'Update',
            PhysicalResourceId: PHYSICAL_ID,
            ResourceProperties: { HandlerArn: ARN(2) },
            OldResourceProperties: { HandlerArn: ARN(3) },
        }
        expect(shouldMigrate(rollback)).toBe(false)
        const { sdk, invoked } = fakeSdk()
        expect(await onEvent(rollback, { sdk })).toEqual({ PhysicalResourceId: PHYSICAL_ID })
        expect(await onEvent({ RequestType: 'Delete', PhysicalResourceId: PHYSICAL_ID }, { sdk })).toEqual({
            PhysicalResourceId: PHYSICAL_ID,
        })
        expect(invoked).toEqual([])
    })

    it('fails, failing the deploy, when the Migrator fails', async () => {
        const { sdk } = fakeSdk({
            FunctionError: 'Unhandled',
            Payload: new TextEncoder().encode('{"errorMessage":"boom"}'),
        })
        await expect(
            onEvent({ RequestType: 'Create', ResourceProperties: { HandlerArn: ARN(1) } }, { sdk }),
        ).rejects.toThrow(/the Migrator failed \(Unhandled\): .*boom/)
    })
})
