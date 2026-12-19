import type { AuditListItem } from '../core/audit-list'
import { AuditListScreen } from './audit-list-screen'

const ignore = () => {}

const rows: AuditListItem[] = [
    {
        id: 'a',
        at: '2026-12-10T09:30:00.000000Z',
        action: 'job.submitted',
        which: 'digest-email',
        actor: { kind: 'person', label: 'Ada Keeper' },
        credentialKind: null,
    },
    {
        id: 'b',
        at: '2026-12-09T16:00:00.000000Z',
        action: 'schedule.fired',
        which: 'digest-email',
        actor: { kind: 'system', name: 'scheduler' },
        credentialKind: null,
    },
    {
        id: 'c',
        at: '2026-12-08T11:05:00.000000Z',
        action: 'membership.invited',
        which: 'member',
        actor: { kind: 'erased' },
        credentialKind: null,
    },
    {
        id: 'd',
        at: '2026-12-07T08:12:00.000000Z',
        action: 'webhook-endpoint.created',
        which: null,
        actor: { kind: 'person', label: null },
        credentialKind: null,
        detail: 'A line an app’s hook gave',
        href: '#',
    },
]

const groups = [
    { id: 'team', owner: 'framework' as const },
    { id: 'jobs', owner: 'framework' as const },
]
const actors = [{ id: 'fixture-lead', label: 'Ada Keeper' }]

const screen = (props: Partial<Parameters<typeof AuditListScreen>[0]>) => (
    <AuditListScreen
        rows={rows}
        query={{}}
        groups={groups}
        actors={actors}
        hasPrevious={false}
        hasNext
        onPrevious={ignore}
        onNext={ignore}
        onQueryChange={ignore}
        {...props}
    />
)

/** A team's activity, its first page, with a next one. */
export const Activity = () => screen({})

/** A later page: Previous and Next. */
export const LaterPage = () => screen({ hasPrevious: true })

/** Rows recorded with a credential other than a session: an API token, a service key, an app's own kind. */
export const Credentials = () =>
    screen({
        rows: [
            { ...rows[0]!, id: 'token', credentialKind: 'api-token' },
            { ...rows[0]!, id: 'key', credentialKind: 'service-key' },
            { ...rows[0]!, id: 'app', credentialKind: 'an-apps-own' },
        ],
        hasNext: false,
    })

/** Filtered to nothing. */
export const NothingMatches = () => screen({ rows: [], query: { q: 'zz' }, hasNext: false })

/** The server refused the query. */
export const Refused = () => screen({ failed: true, query: { group: 'jobs' } })

/** The first page is loading. */
export const Loading = () => screen({ rows: [], loading: true, hasNext: false })
