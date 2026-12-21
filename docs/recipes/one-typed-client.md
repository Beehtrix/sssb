# Recipe: one typed client, for the server and the static demo

Your screens call your API. On the server a call is a `fetch` to a route; in the static demo, which has no server,
something in the page has to answer it. Write each screen's two answers separately and they drift, and the drift shows
in the refusals: the demo says "not found" where the server says "forbidden", or shows why a change was refused while
the server's screen shows only that it was. This page gives them one shape: one interface, an HTTP implementation and
an in-memory one, one hook, and one test run against both.

SSSB's apps don't do this: the showcase writes its demo's twins feature by feature, with no shared client. Use it when
several screens call the same API. The example is the showcase's ticket status
(`apps/showcase/src/app/api/tickets/[id]/route.ts`); the files below are yours to write.

## 1. The interface, the refusal, and HTTP

`apps/<app>/src/components/tickets-api.tsx`:

```tsx
'use client'

import { createContext, useContext } from 'react'
import type { TicketStatus } from '@/domain/tickets'

export interface Ticket {
    id: string
    status: TicketStatus
}

/** A call that was refused: the HTTP status, and the body's `error`, which a screen turns into words. */
export class Refusal extends Error {
    readonly status: number
    readonly reason: string

    constructor(status: number, reason: string) {
        super(`${status} ${reason}`)
        this.name = 'Refusal'
        this.status = status
        this.reason = reason
    }
}

/** What the screens may ask. One method per thing a screen does. */
export interface TicketsApi {
    setStatus(id: string, status: TicketStatus): Promise<Ticket>
}

export function httpTicketsApi(fetchJson: (input: string, init?: RequestInit) => Promise<Response>): TicketsApi {
    return {
        async setStatus(id, status) {
            const response = await fetchJson(`/api/tickets/${encodeURIComponent(id)}`, {
                method: 'PATCH',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ status }),
            })
            const body = (await response.json().catch(() => ({}))) as { ticket?: Ticket; error?: string }
            if (!response.ok || !body.ticket) throw new Refusal(response.status, body.error ?? 'unknown')
            return body.ticket
        },
    }
}

const TicketsApiContext = createContext<TicketsApi | null>(null)

export const TicketsApiProvider = TicketsApiContext.Provider

/** The one way a screen reaches the API, on either host. */
export function useTicketsApi(): TicketsApi {
    const api = useContext(TicketsApiContext)
    if (!api) throw new Error('useTicketsApi: no TicketsApiProvider above this screen')
    return api
}
```

The refusal carries both halves of the route's answer: the status, and the body's `error`. Keep the second. A status
alone cannot tell a forbidden step in a lifecycle from a lost race, and `response.statusText` is not your reason.
`useKitFetch` (`@sssb/kit/components/kit-fetch`) is what you pass as `fetchJson`, so a refused session is sent to sign
in as everywhere else. A write is sent once: a waking database reaches the screen as a refusal whose reason is
`database-unavailable`.

## 2. In memory

`apps/<app>/src/demo-static/tickets-api-memory.ts`:

```ts
import { type AbilityActor, defineAbilitiesFor } from '@sssb/kit/core/abilities'
import { Refusal, type Ticket, type TicketsApi } from '@/components/tickets-api'
import { ticketMachine } from '@/domain/tickets'

/** A row of the twin's. `orgId` holds what the actor's `activeOrgId` holds: in the static demo, the team's slug. */
export interface TeamTicket extends Ticket {
    orgId: string
}

export function memoryTicketsApi<Row extends TeamTicket>({
    actor,
    tickets,
    save,
}: {
    actor: AbilityActor
    /** The tickets of the person's own tenant. */
    tickets: () => readonly Row[]
    save: (ticket: Row) => void
}): TicketsApi {
    return {
        async setStatus(id, status) {
            // The route's order once a request is well formed: may this person change the team's tickets (403), is
            // this one the team's (404), is the step allowed (409).
            const orgId = actor.activeOrgId
            if (!defineAbilitiesFor(actor).can('update', { type: 'Ticket', orgId })) {
                throw new Refusal(403, 'forbidden')
            }
            const ticket = tickets().find((t) => t.id === id && t.orgId === orgId)
            if (!ticket) throw new Refusal(404, 'not found')
            if (!ticketMachine.canTransition(ticket.status, status)) throw new Refusal(409, 'invalid-transition')
            save({ ...ticket, status })
            return { id, status }
        },
    }
}
```

It judges with the same code the server does, the abilities (`defineAbilitiesFor`) and the state machine, and **in the
same order**. SSSB's ticket route authorizes before it looks the row up, so a person who may not write is told 403
whether or not the ticket exists, and another team's ticket is a 404 to someone who may. A twin that looks up first
answers 404 where the server answers 403, and tells them which ids exist.

The twin leaves out what the route checks before that: the session, the body's shape, and that the id is a uuid (a 404
from `requireUuidParam`, whoever asks). The client's types keep the body right, a screen sends only ids it was given,
and a demo's ids need not be uuids.

## 3. One hook, two providers

Screens call `useTicketsApi()` and never `fetch`, so they run on either host. On the server, client glue provides the
HTTP one:

```tsx
export function TicketsOverHttp({ children }: { children: ReactNode }) {
    const fetchJson = useKitFetch()
    const api = useMemo(() => httpTicketsApi(fetchJson), [fetchJson])
    return <TicketsApiProvider value={api}>{children}</TicketsApiProvider>
}
```

A screen turns the refusal's `reason` into words from your catalog, here through the `refused` it is handed:

```tsx
export function ResolveButton({
    id,
    label,
    refused,
}: {
    id: string
    label: string
    /** Your catalog's words for a reason, `unknown` included. */
    refused: (reason: string) => string
}) {
    const tickets = useTicketsApi()
    const [reason, setReason] = useState<string | null>(null)
    async function resolve() {
        setReason(null)
        try {
            await tickets.setStatus(id, 'resolved')
        } catch (error) {
            // A call that never got an answer has no reason of its own.
            setReason(error instanceof Refusal ? error.reason : 'unknown')
        }
    }
    return (
        <>
            <Button onClick={() => void resolve()}>{label}</Button>
            {reason !== null && <Alert color="red">{refused(reason)}</Alert>}
        </>
    )
}
```

In the static demo, your composition root (`apps/<app>/src/demo-static/app.tsx`) wraps the screen in
`TicketsApiProvider` with `memoryTicketsApi`, built on each render from the actor it already makes for the ability
check and the rows **of the person's tenant** (a team's slug says nothing across tenants). Give `save` your demo's
whole edit, its audit row and notice included, as `applyDemoTicketChanges` does in the showcase, not a bare setter.

## 4. The parity test

`apps/<app>/src/demo-static/tickets-api.parity.test.ts` runs one list of cases against both. The HTTP side calls the
real route over the simulated database, standing in only for the session, so a route that changes its order, or
an `error` string these cases expect, fails its half:

```ts
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { makeTestTmpDir } from '@sssb/tools/testing/tmp-dir'
import { httpTicketsApi, type TicketsApi } from '@/components/tickets-api'
import { memoryTicketsApi, type TeamTicket } from './tickets-api-memory'

// The real route over the simulated database: only the session is stood in for.
const h = vi.hoisted(() => ({ requireUser: vi.fn() }))
vi.mock('@sssb/kit/adapters/index', async () => ({
    auth: { requireUser: h.requireUser },
    db: (await import('@sssb/kit/adapters/fake/db')).fakeDb,
}))

const tmp = makeTestTmpDir('tickets-parity-')
// The first use of the database migrates and seeds it, which can outlast a test's budget on a busy machine.
beforeAll(async () => {
    process.env['APP_DATA_DIR'] = tmp
    await (await import('@sssb/kit/adapters/fake/db')).fakeDb.ready()
}, 120_000)
afterAll(() => {
    delete process.env['APP_DATA_DIR']
})

type Role = 'member' | 'restricted'
/** One implementation, signed in as `role` in a team, with an open ticket of that team's and one of another's. */
type Connect = (role: Role) => Promise<{ api: TicketsApi; mine: string; theirs: string }>

const MISSING = '00000000-0000-4000-8000-000000000000'

const inMemory: Connect = async (role) => {
    const rows: TeamTicket[] = [
        { id: 'mine', orgId: 'frontline', status: 'open' },
        { id: 'theirs', orgId: 'another', status: 'open' },
    ]
    const actor = {
        credential: { kind: 'session', id: null },
        userId: 'user-ada',
        role,
        restricted: role === 'restricted',
        activeOrgId: 'frontline',
        manageAll: false,
    } as const
    const save = (next: TeamTicket) => {
        rows[rows.findIndex((r) => r.id === next.id)] = next
    }
    return { api: memoryTicketsApi({ actor, tickets: () => rows, save }), mine: 'mine', theirs: 'theirs' }
}

const overHttp: Connect = async (role) => {
    const { db } = await import('@sssb/kit/adapters/index')
    const { tenantIdForSlug } = await import('@sssb/kit/db/tenant-lookup')
    const { orgIdForSlug } = await import('@sssb/kit/db/org-lookup')
    const { createTicket } = await import('@/domain/db/tickets')
    const { PATCH } = await import('@/app/api/tickets/[id]/route')

    const tenantId = (await tenantIdForSlug(db, 'northwind'))!
    const open = async (team: string) => {
        const orgId = (await orgIdForSlug(db, tenantId, team))!
        const ticket = await createTicket(db, { tenantId, fallbackSlug: 'northwind', orgId, subject: 'P', body: '' })
        return ticket.id
    }
    h.requireUser.mockResolvedValue({
        id: 'user-ada',
        name: 'Dana Okoye',
        email: 'dana.okoye@example.test',
        emailVerified: true,
        role,
        locale: 'en',
        tenantSlug: 'northwind',
        orgSlug: 'frontline',
        restricted: role === 'restricted',
    })
    const toRoute = (input: string, init?: RequestInit) => {
        const url = new URL(input, 'http://localhost')
        const id = decodeURIComponent(url.pathname.split('/').pop()!)
        return PATCH(new Request(url, init), { params: Promise.resolve({ id }) })
    }
    return { api: httpTicketsApi(toRoute), mine: await open('frontline'), theirs: await open('platform') }
}

describe.each([
    ['in memory', inMemory],
    ['over HTTP', overHttp],
])('TicketsApi %s', (_name, connect) => {
    test("a member moves their team's ticket", async () => {
        const { api, mine } = await connect('member')
        await expect(api.setStatus(mine, 'pending')).resolves.toMatchObject({ id: mine, status: 'pending' })
    })

    test('a person who may not write is told 403, whether or not the ticket exists', async () => {
        const { api, mine } = await connect('restricted')
        for (const id of [mine, MISSING]) {
            await expect(api.setStatus(id, 'pending')).rejects.toMatchObject({ status: 403, reason: 'forbidden' })
        }
    })

    test("another team's ticket is 404, as a missing one is", async () => {
        const { api, theirs } = await connect('member')
        for (const id of [theirs, MISSING]) {
            await expect(api.setStatus(id, 'pending')).rejects.toMatchObject({ status: 404, reason: 'not found' })
        }
    })

    test('a step the lifecycle forbids keeps its reason', async () => {
        const { api, mine } = await connect('member')
        await expect(api.setStatus(mine, 'open')).rejects.toMatchObject({ status: 409, reason: 'invalid-transition' })
    })
})
```

`platform` and `frontline` are teams of the showcase's seed; use two of yours. When you add a method, add its refusals
here first: one 403, one 404 and one with a reason.
