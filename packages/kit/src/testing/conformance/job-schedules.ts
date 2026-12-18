import * as jobsSeam from '@sssb/app-config/jobs'
import { appJobKinds } from '@sssb/app-config/jobs'
import { jobSchedules } from '@sssb/app-config/seed'
import { parseScheduleSpec } from '../../core/schedules'
import type { CheckImpl } from './types'

/**
 * `job-schedules`: a recurring app job runs where the app is deployed, not only in `pnpm dev`. The seed's
 * `jobSchedules` exist only in a simulated world (a deployment has no seed), so an app kind the seed alone schedules
 * never runs for a real team. The jobs seam's `teamSchedules` is what gives every team its schedule there (the
 * scheduled tick keeps them), and `ensureTeamSchedule` (`@sssb/kit/db/schedules`) what gives one team its own. An app
 * whose own code creates the rows opts out with the reason. Framework kinds (the digest) are not the app's to declare.
 */
export const jobSchedulesCheck: CheckImpl = {
    tests: {
        'every teamSchedules entry names an app job kind and a schedule SSSB takes': () => {
            const problems = teamScheduleProblems(seamTeamSchedules(), appJobKinds)
            if (problems.length > 0) throw new Error(problems.join('\n'))
        },
        'no app job kind is scheduled by the seed alone': () => {
            const problems = seedOnlyScheduleProblems(jobSchedules, seamTeamSchedules(), appJobKinds)
            if (problems.length > 0) throw new Error(problems.join('\n'))
        },
    },
}

/** The jobs seam's optional `teamSchedules`, read through the namespace so an app without it builds. */
function seamTeamSchedules(): Record<string, unknown> {
    return ((jobsSeam as Record<string, unknown>)['teamSchedules'] as Record<string, unknown> | undefined) ?? {}
}

const SEAM = 'src/app-config/jobs.ts'

/** One line per `teamSchedules` entry the scheduled tick would leave out, saying why and what to do. */
export function teamScheduleProblems(teamSchedules: Record<string, unknown>, kinds: readonly string[]): string[] {
    const problems: string[] = []
    for (const [kind, spec] of Object.entries(teamSchedules)) {
        if (!kinds.includes(kind)) {
            problems.push(
                `teamSchedules in ${SEAM} names '${kind}', which is not one of appJobKinds: the tick schedules app ` +
                    'kinds only. Add it to appJobKinds with its handler, or take the entry out.',
            )
            continue
        }
        try {
            parseScheduleSpec(spec)
        } catch (error) {
            problems.push(
                `teamSchedules in ${SEAM}: '${kind}' has a schedule SSSB does not take (${(error as Error).message}), ` +
                    'so no team gets it. Use { type: "interval", everyMinutes }, { type: "daily", atUtcHour, ' +
                    'atUtcMinute } or { type: "weekly", utcDay, atUtcHour, atUtcMinute }.',
            )
        }
    }
    return problems
}

/** One line per app kind the seed schedules that `teamSchedules` does not name, saying what to do. */
export function seedOnlyScheduleProblems(
    seeded: readonly { tenantSlug: string; orgSlug: string; kind: string }[],
    teamSchedules: Record<string, unknown>,
    kinds: readonly string[],
): string[] {
    const teamsByKind = new Map<string, string[]>()
    for (const row of seeded) {
        if (!kinds.includes(row.kind) || row.kind in teamSchedules) continue
        teamsByKind.set(row.kind, [...(teamsByKind.get(row.kind) ?? []), `${row.tenantSlug}/${row.orgSlug}`])
    }
    return [...teamsByKind].map(
        ([kind, teams]) =>
            `The seed schedules the app job '${kind}' (${teams.join(', ')}), and a deployment has no seed, so it would ` +
            `never run there. If every team runs it, name it in teamSchedules in ${SEAM} ` +
            `(export const teamSchedules = { '${kind}': { type: 'daily', atUtcHour: 2, atUtcMinute: 0 } }) and drop ` +
            'the seed rows. If a team opts into it, create its schedule with ensureTeamSchedule from ' +
            '@sssb/kit/db/schedules in the route that turns it on, take it out of the seed too, and opt out of ' +
            "'job-schedules' (with your reason) only if the seed must still schedule it.",
    )
}
