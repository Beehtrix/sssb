import { describe, expect, it } from 'vitest'
import { OPTIONAL_PORTS } from '../adapters/real/optional-ports'
import { APP_PORT_CHOICES, declaredPorts, parseAppPorts } from './app-ports'

const DEFAULTS = { llm: 'anthropic', email: 'mailgun', inboundEmail: 'mailgun', jobs: 'codebuild', storage: 's3' }

describe('parseAppPorts', () => {
    it('reads no declaration as every port at its default, and a port left out at its own', () => {
        expect(parseAppPorts(undefined, 'x')).toEqual(DEFAULTS)
        expect(parseAppPorts({ storage: 'none', llm: 'none' }, 'x')).toEqual({
            ...DEFAULTS,
            storage: 'none',
            llm: 'none',
        })
    })

    it('refuses a port SSSB does not know, a choice it does not know, and anything but an object', () => {
        expect(() => parseAppPorts({ storag: 'none' }, 'the seam')).toThrow(/the seam names "storag"/)
        expect(() => parseAppPorts({ storage: 'gcs' }, 'the seam')).toThrow(/the seam\.storage must be one of s3/)
        expect(() => parseAppPorts({ jobs: 3 }, 'the seam')).toThrow(/jobs must be one of/)
        for (const value of [null, 'none', ['storage']]) {
            expect(() => parseAppPorts(value, 'the seam'), JSON.stringify(value)).toThrow(/must be an object/)
        }
    })
})

describe("the ports' choices", () => {
    it("are the deployment's switches, in order, the first being the switch's default", () => {
        expect(Object.keys(APP_PORT_CHOICES).sort()).toEqual(Object.keys(OPTIONAL_PORTS).sort())
        for (const port of Object.keys(APP_PORT_CHOICES) as (keyof typeof APP_PORT_CHOICES)[]) {
            expect(Object.keys(OPTIONAL_PORTS[port].env), port).toEqual([...APP_PORT_CHOICES[port]])
            expect(OPTIONAL_PORTS[port].default, port).toBe(APP_PORT_CHOICES[port][0])
        }
    })
})

describe('declaredPorts', () => {
    it("reads the fixture's identity seam, which declares none: every port in use", () => {
        expect(declaredPorts()).toEqual(DEFAULTS)
    })
})
