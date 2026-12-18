import { describe, expect, it } from 'vitest'
import { seedOnlyScheduleProblems, teamScheduleProblems } from './job-schedules'

const KINDS = ['export-dockets', 'sweep-dockets'] as const
const DAILY = { type: 'daily', atUtcHour: 2, atUtcMinute: 0 }

// Each app's own conformance suite runs the check over its seam and seed; these cover its judgement.
describe('the job-schedules check', () => {
    it('passes an app with no teamSchedules, or one whose entries name app kinds with schedules SSSB takes', () => {
        expect(teamScheduleProblems({}, KINDS)).toEqual([])
        expect(teamScheduleProblems({ 'sweep-dockets': DAILY }, KINDS)).toEqual([])
    })

    it('fails an entry for a kind that is not an app kind, and a schedule SSSB does not take, naming each', () => {
        const problems = teamScheduleProblems(
            { 'digest-email': DAILY, 'sweep-dockets': { type: 'daily', atUtcHour: 25, atUtcMinute: 0 } },
            KINDS,
        )
        expect(problems).toHaveLength(2)
        expect(problems[0]).toMatch(/'digest-email', which is not one of appJobKinds/)
        expect(problems[1]).toMatch(/'sweep-dockets' has a schedule SSSB does not take/)
    })

    it('passes a seed that schedules framework kinds, or app kinds teamSchedules also names', () => {
        const seeded = [
            { tenantSlug: 'harbor', orgSlug: 'depot', kind: 'digest-email' },
            { tenantSlug: 'harbor', orgSlug: 'depot', kind: 'sweep-dockets' },
        ]
        expect(seedOnlyScheduleProblems(seeded, { 'sweep-dockets': DAILY }, KINDS)).toEqual([])
    })

    it('fails an app kind the seed alone schedules, once per kind, naming its teams and both ways out', () => {
        const seeded = [
            { tenantSlug: 'harbor', orgSlug: 'depot', kind: 'export-dockets' },
            { tenantSlug: 'lakeside', orgSlug: 'wharf', kind: 'export-dockets' },
        ]
        const problems = seedOnlyScheduleProblems(seeded, {}, KINDS)
        expect(problems).toHaveLength(1)
        expect(problems[0]).toMatch(/'export-dockets' \(harbor\/depot, lakeside\/wharf\)/)
        expect(problems[0]).toMatch(/teamSchedules in src\/app-config\/jobs\.ts/)
        expect(problems[0]).toMatch(/ensureTeamSchedule from @sssb\/kit\/db\/schedules/)
    })
})
