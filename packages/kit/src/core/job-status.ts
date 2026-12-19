import { defineStateMachine } from './state-machine'

/**
 * A job's statuses and the hops between them: pure, with no seam module, so the static demo reads them as the server
 * does (`./jobs.ts`, which re-exports them, imports the app's jobs seam and through it every handler).
 */
export const JOB_STATUSES = ['queued', 'running', 'completed', 'failed'] as const
export type JobStatus = (typeof JOB_STATUSES)[number]

/**
 * The job lifecycle. No queued -> completed shortcut on purpose: even an instant fake records the
 * full story (queued -> running -> completed), so the timeline reads identically whether the work
 * ran in-process (fake) or on CodeBuild (real). Both terminal states have no outgoing transitions.
 */
export const jobStatusMachine = defineStateMachine<JobStatus>({
    queued: ['running', 'failed'],
    running: ['completed', 'failed'],
    completed: [],
    failed: [],
})

/**
 * The statuses whose hop fires the `job.status_changed` webhook event: every status a transition reaches (`running`,
 * `completed`, `failed`), since the server's `recordJobStatus` (`../db/jobs.ts`) emits on every hop; a job's opening
 * `queued`, a row written as it is, is no hop. One list for the server and the static demo's twin
 * (`../demo-static/world.ts`), which emits at each of these hops too.
 */
export const JOB_STATUS_CHANGED_STATUSES: readonly JobStatus[] = JOB_STATUSES.filter((to) =>
    JOB_STATUSES.some((from) => jobStatusMachine.canTransition(from, to)),
)
