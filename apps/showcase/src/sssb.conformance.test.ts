import path from 'node:path'
import { conformanceSuite } from '@sssb/kit/testing'

// SSSB's conformance suite, run against THIS app's seam and route tree (ADR-0014 part 3). Keep this file in the app's
// own tree: that is what makes the checks run by default. Leaving a check out takes a named opt-out with a reason,
// `optOut: { '<check id>': '<why>' }`; the ids are in @sssb/kit/testing/checks.json.
conformanceSuite({
    appDir: path.resolve(import.meta.dirname, '..'),
    optOut: {
        'job-schedules':
            "the seed's nightly export-tickets for the frontline desk shows one team's own schedule in the simulated " +
            'world; the reference app is deployed nowhere, so no real team needs it (an app that is would create it ' +
            'with ensureTeamSchedule)',
        'sms-channel':
            "the showcase lists 'sms' to show SMS in the simulated world's Messages tab; it is deployed nowhere, so it " +
            "supplies no real channel (an app that is deployed exports its SMS adapter as the server seam's smsChannel)",
    },
    orgIdSources: {
        'src/domain/db/escalations.ts': {
            'own-query':
                "joins organizations twice for the two sides' names only; the active org's id it filters by is the " +
                "route's, from orgIdForSlug through resolveOrgContext (src/app/api/org-context.ts)",
        },
    },
})
