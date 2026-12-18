// @ts-check
import { TextEncoder } from 'node:util'
import { describe, expect, it } from 'vitest'
import { failureOf, onEvent, PHYSICAL_ID, shouldMigrate, versionOf } from './assets/migrate-before-server/index.mjs'

const ARN = (/** @type {number} */ n) => `arn:aws:lambda:us-east-1:111111111111:function:app-Migrator-AbC:${n}`

/** A fake of the runtime's SDK: records each invoke, answers as told, and says the stack's status. */
function fakeSdk(
    /** @type {{ FunctionError?: string, Payload?: Uint8Array }} */ answer = {},
    /** @type {string | Error} */ stackStatus = 'UPDATE_IN_PROGRESS',
) {
    /** @type {any[]} */
    const invoked = []
    class Command {
        /** @param {any} input */
        constructor(input) {
            this.input = input
        }
    }
    const sdk = async (/** @type {string} */ name) =>
        name === '@aws-sdk/client-cloudformation'
            ? {
                  CloudFormationClient: class {
                      async send() {
                          if (stackStatus instanceof Error) throw stackStatus
                          return { Stacks: [{ StackStatus: stackStatus }] }
                      }
                  },
                  DescribeStacksCommand: Command,
              }
            : {
                  LambdaClient: class {
                      /** @param {any} command */
                      async send(command) {
                          invoked.push(command.input)
                          return answer
                      }
                  },
                  InvokeCommand: Command,
              }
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

    it('runs nothing while the stack rolls back, whatever the versions say', async () => {
        const { sdk, invoked } = fakeSdk({}, 'UPDATE_ROLLBACK_IN_PROGRESS')
        const event = {
            RequestType: 'Update',
            StackId: 'arn:aws:cloudformation:us-east-1:111111111111:stack/app/1',
            ResourceProperties: { HandlerArn: ARN(4) },
            OldResourceProperties: { HandlerArn: ARN(3) },
        }
        expect(await onEvent(event, { sdk })).toEqual({ PhysicalResourceId: PHYSICAL_ID })
        expect(invoked).toEqual([])
    })

    it('runs a replaced Migrator, whose versions start again at 1, and runs where the status cannot be read', async () => {
        const replaced = {
            RequestType: 'Update',
            StackId: 'arn:aws:cloudformation:us-east-1:111111111111:stack/app/1',
            ResourceProperties: { HandlerArn: 'arn:aws:lambda:us-east-1:111111111111:function:app-Migrator2-XyZ:1' },
            OldResourceProperties: { HandlerArn: ARN(9) },
        }
        expect(shouldMigrate(replaced)).toBe(true)
        const { sdk, invoked } = fakeSdk({}, new Error('AccessDenied'))
        await onEvent(replaced, { sdk })
        expect(invoked).toHaveLength(1)
    })

    it("gives the deploy the Migrator's error type and message, never its stack trace", () => {
        const payload = JSON.stringify({ errorType: 'Error', errorMessage: 'boom', trace: ['x'.repeat(5000)] })
        expect(failureOf(payload)).toBe('Error: boom')
        expect(failureOf('y'.repeat(5000))).toHaveLength(1000)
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
