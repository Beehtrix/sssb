import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { loadAppMessages } from '@sssb/app-config/messages'
import { NextIntlClientProvider } from 'next-intl'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
    FRAMEWORK_AUDIT_ACTIONS,
    type FrameworkAuditAction,
    SCHEDULER_AUDIT_ACTOR,
    WEBHOOKS_AUDIT_ACTOR,
} from '../core/audit'
import enFramework from '../i18n/messages/en.json'
import { mergeMessages } from '../i18n/messages'
import type { DemoWorldOptions } from './contracts'
import { useDemoWorld } from './world'

/**
 * Which events write an audit row: the server's list, `FRAMEWORK_AUDIT_ACTIONS` (@sssb/kit/core/audit). The static
 * demo's world writes each of SSSB's verbs where it has the event, and the ones it does not write are named here with
 * why. A verb added to the server's list fails this file until the demo writes it or it is named below, and a verb
 * named below that the demo writes after all fails it too, so the list says only what is true.
 */
const NOT_IN_THE_DEMO: Partial<Record<FrameworkAuditAction, string>> = {
    'schedule.disabled':
        "the demo's schedules come from the seed and the jobs seam's teamSchedules, whose specs parse, so none is turned off",
    'org.binding-refused': 'the demo has no identity provider organization to bind a team to',
    'org.time-zone-set': "the demo's team screen offers no team time zone",
    'audit.purged': 'the demo keeps its trail for the session, with no retention period to purge by',
    'cli-login.approved': 'the demo has no command-line login approval page',
    'device-login.approved': 'the demo has no device login approval page',
    'device-login.denied': 'the demo has no device login approval page',
    'sign-in.failed': 'no caller ever presents a demo personal token',
    'personal-data.erasure-replayed': 'the demo has no database to restore, so nothing is replayed',
    'personal-data.erasure-stuck': "the demo's erasure runs in one step, which cannot fail",
    'personal-data.export-cancelled': 'the demo makes a copy at once, so none is ever open to cancel',
    'personal-data.export-expired':
        'the demo expires a copy without recording it: an earlier one when a newer is made, one past its 7 days as it is read',
}

/** The demo's own source (not its tests), as one text: where each verb it writes is named. */
function demoSource(): string {
    const dir = import.meta.dirname
    const files = readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter(
        (file) => /\.tsx?$/.test(file) && !/\.(test|stories)\.tsx?$/.test(file),
    )
    return files.map((file) => readFileSync(path.join(dir, file), 'utf8')).join('\n')
}

type World = ReturnType<typeof useDemoWorld>

async function renderWorld(options: DemoWorldOptions = {}): Promise<{ current: World }> {
    const messages = mergeMessages(enFramework, await loadAppMessages('en'))
    const result = {} as { current: World }
    function Probe() {
        result.current = useDemoWorld(options)
        return null
    }
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const root = createRoot(document.createElement('div'))
    await act(async () => {
        root.render(
            <NextIntlClientProvider locale="en" messages={messages}>
                <Probe />
            </NextIntlClientProvider>,
        )
    })
    unmounts.push(() => root.unmount())
    return result
}

const unmounts: Array<() => void> = []
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
    vi.useRealTimers()
})

const T0 = Date.parse('2026-11-17T12:00:00.000Z')
const MINUTE = 60_000

describe("the demo's audit trail", () => {
    it("writes every verb of the server's list, or names it here with why, and never both", () => {
        const source = demoSource()
        const writes = (verb: string) => source.includes(`'${verb}'`)
        const missing = FRAMEWORK_AUDIT_ACTIONS.filter((verb) => !writes(verb) && !(verb in NOT_IN_THE_DEMO))
        expect(missing, 'verbs the demo neither writes nor names as not in the demo').toEqual([])
        const both = Object.keys(NOT_IN_THE_DEMO).filter(writes)
        expect(both, 'verbs named as not in the demo that it writes after all').toEqual([])
        for (const verb of Object.keys(NOT_IN_THE_DEMO)) expect(FRAMEWORK_AUDIT_ACTIONS).toContain(verb)
    })

    it('records a submitted job, a fired schedule, and a delivery delivered and one dead, as the server does', async () => {
        vi.useFakeTimers({ toFake: ['Date'] })
        vi.setSystemTime(T0)
        const world = await renderWorld({ teamSchedules: { 'quiet-dockets': { type: 'interval', everyMinutes: 60 } } })
        act(() => world.current.signIn('fixture-lead'))
        act(() => world.current.setActiveOrgSlug('depot'))
        act(() =>
            world.current.createEndpoint({ url: 'https://ok.example.test/hook', eventKinds: ['job.status_changed'] }),
        )
        act(() => world.current.startJob('export-dockets'))
        const job = world.current.jobs[0]!
        const rows = (action: string) => world.current.auditEntries.filter((entry) => entry.action === action)

        expect(rows('job.submitted')).toEqual([
            expect.objectContaining({
                actorUserId: 'fixture-lead',
                subjectType: 'Job',
                subjectId: job.id,
                orgSlug: 'depot',
                detail: { jobKind: 'export-dockets' },
            }),
        ])

        // Ten minutes on, with the clock not advanced: the drain's rows are dated then, as the server's (never at the
        // moment the demo opened).
        vi.setSystemTime(T0 + 10 * MINUTE)
        act(() => world.current.runDueDeliveriesNow())
        expect(rows('webhook.delivered').length).toBeGreaterThan(0)
        expect(rows('webhook.delivered')[0]!.at).toBe(new Date(T0 + 10 * MINUTE).toISOString())
        expect(rows('webhook.delivered')[0]).toMatchObject({
            actorUserId: WEBHOOKS_AUDIT_ACTOR,
            subjectType: 'WebhookDelivery',
            orgSlug: 'depot',
            detail: { eventKind: 'job.status_changed', endpointId: world.current.endpoints[0]!.id, attempts: 1 },
        })

        // The schedule fires an hour on, and the job it starts queues its deliveries; the endpoint is turned off before
        // they are attempted, so they die, as the server's drain records it.
        act(() => world.current.clock.advance(61 * MINUTE))
        act(() => world.current.toggleEndpoint(world.current.endpoints[0]!.id, false))
        const fired = rows('schedule.fired').find((entry) => entry.orgSlug === 'depot')
        // Dated on the world clock the advance moved, as the server's rows take the database's (world) now: never the
        // time before it.
        expect(fired?.at).toBe(new Date(T0 + 10 * MINUTE + 61 * MINUTE).toISOString())
        expect(fired).toMatchObject({
            actorUserId: SCHEDULER_AUDIT_ACTOR,
            subjectType: 'JobSchedule',
            subjectId: 'team-schedule-harbor-depot-quiet-dockets',
            detail: { jobKind: 'quiet-dockets', jobId: expect.any(String) },
        })
        act(() => world.current.runDueDeliveriesNow())
        expect(rows('webhook.dead')[0]!.at).toBe(new Date(T0 + 10 * MINUTE + 61 * MINUTE).toISOString())
        expect(rows('webhook.dead')[0]).toMatchObject({
            actorUserId: WEBHOOKS_AUDIT_ACTOR,
            subjectType: 'WebhookDelivery',
            detail: { eventKind: 'job.status_changed', reason: 'endpoint-disabled' },
        })
    })
})
