import { loadAppMessages } from '@sssb/app-config/messages'
import { NextIntlClientProvider } from 'next-intl'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import enFramework from '../i18n/messages/en.json'
import { mergeMessages } from '../i18n/messages'
import { JOB_STATUS_CHANGED_STATUSES } from '../core/job-status'
import { useDemoWorld } from './world'

/**
 * A job's hops emit what the server emits, for the JOB's org, whoever is looking: the `job.status_changed` webhook to
 * that org's endpoints at every hop the server's recordJobStatus emits for (`JOB_STATUS_CHANGED_STATUSES`, the one list
 * both read: into `running`, and to the end), from every path; and the notification to its admins at the end, from
 * every path but the service actor's (its server route calls recordJobStatus alone).
 */

type World = ReturnType<typeof useDemoWorld>

async function renderWorld(): Promise<{ current: World }> {
    const messages = mergeMessages(enFramework, await loadAppMessages('en'))
    const result = {} as { current: World }
    function Probe() {
        result.current = useDemoWorld()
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
})

/** Ada administers depot and annex: an endpoint on each, then a held job started in depot. */
async function heldDepotJob() {
    const world = await renderWorld()
    act(() => world.current.signIn('fixture-lead'))
    act(() => world.current.setActiveOrgSlug('depot'))
    act(() =>
        world.current.createEndpoint({ url: 'https://depot.example.test/hook', eventKinds: ['job.status_changed'] }),
    )
    act(() => world.current.setActiveOrgSlug('annex'))
    act(() =>
        world.current.createEndpoint({ url: 'https://annex.example.test/hook', eventKinds: ['job.status_changed'] }),
    )
    act(() => world.current.setActiveOrgSlug('depot'))
    act(() => world.current.setFeatureFlag('jobs-held', true))
    act(() => world.current.startJob('export-dockets'))
    const job = world.current.jobs[0]!
    expect(job).toMatchObject({ orgSlug: 'depot', status: 'queued' })
    const endpointOf = (org: string) => world.current.endpoints.find((e) => e.orgSlug === org)!.id
    const deliveredTo = () => [...new Set(world.current.deliveries.map((d) => d.endpointId))]
    /** The statuses the job's webhooks carried, in the order they were emitted (the list is newest first). */
    const emitted = () =>
        world.current.deliveries
            .filter((d) => (d.payload as { jobId: string }).jobId === job.id)
            .map((d) => (d.payload as { status: string }).status)
            .reverse()
    /** The hops the job's timeline records that the server emits for: what `emitted` must be. */
    const hops = () =>
        world.current.jobs
            .find((j) => j.id === job.id)!
            .timeline.slice(1)
            .map((entry) => entry.status)
            .filter((status) => (JOB_STATUS_CHANGED_STATUSES as readonly string[]).includes(status))
    const jobNotices = () => world.current.notifications.filter((n) => n.kind === 'job.completed').length
    return { world, job, endpointOf, deliveredTo, jobNotices, emitted, hops }
}

describe('demo job hops', () => {
    it("delivers a held job's webhook to the job's org, even when run from another org", async () => {
        const { world, endpointOf, deliveredTo, emitted, hops } = await heldDepotJob()
        act(() => world.current.setActiveOrgSlug('annex'))
        act(() => world.current.runPendingJobs())
        expect(deliveredTo()).toEqual([endpointOf('depot')])
        expect(emitted()).toEqual(['running', 'completed'])
        expect(emitted()).toEqual(hops())
    })

    it('emits the webhook, and notifies no one, when a service actor completes the job (as its route does)', async () => {
        const { world, job, endpointOf, deliveredTo, jobNotices, emitted, hops } = await heldDepotJob()
        const before = jobNotices()
        const driver = world.current.serviceDriver({ tenantSlug: 'harbor', orgSlug: 'depot' }, () => {})
        await act(async () => {
            expect(await driver.claim(job.id)).toBe('applied')
        })
        await act(async () => {
            expect(await driver.complete(job.id)).toBe('applied')
        })
        expect(deliveredTo()).toEqual([endpointOf('depot')])
        expect(emitted()).toEqual(['running', 'completed'])
        expect(emitted()).toEqual(hops())
        expect(jobNotices()).toBe(before)
    })

    it('emits them when the builder completes the job', async () => {
        const { world, endpointOf, deliveredTo, jobNotices, emitted, hops } = await heldDepotJob()
        const before = jobNotices()
        const driver = world.current.builderDriver([], () => {})
        const [build] = await driver.listBuilds()
        await act(async () => {
            expect(await driver.deliver(build!)).toBe('applied')
        })
        expect(deliveredTo()).toEqual([endpointOf('depot')])
        // The builder's one completion walks a queued job through running, and each hop emits.
        expect(emitted()).toEqual(['running', 'completed'])
        expect(emitted()).toEqual(hops())
        expect(jobNotices()).toBeGreaterThan(before)
    })
})
