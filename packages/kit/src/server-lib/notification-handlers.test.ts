// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { AuthUser } from '../ports/auth'
import { markNotificationsReadPOST, notificationsGET } from './notification-handlers'

/**
 * The bell's two handlers (safeinsights/sssb#565), as an app mounts them: each reads only the signed-in person's own
 * notifications, by the session's user id, in the session's tenant, after authorizing the self-only `Notification`
 * subject; marking read takes no ids or a list of row ids, and anything else is a 400, never a silent mark-all.
 */

const h = vi.hoisted(() => ({ requireUser: vi.fn(), tenantIdForSlug: vi.fn(), feed: vi.fn(), markRead: vi.fn() }))
vi.mock('../adapters/index', () => ({ auth: { requireUser: h.requireUser }, db: {} }))
vi.mock('../db/tenant-lookup', () => ({ tenantIdForSlug: h.tenantIdForSlug }))
vi.mock('../db/notifications', () => ({ getNotificationsForRecipient: h.feed, markNotificationsRead: h.markRead }))

const ID = 'f0000000-0000-4000-8000-000000000001'

const person = (over: Partial<AuthUser> = {}): AuthUser => ({
    id: 'fixture-crew',
    name: 'Cy Rigger',
    email: 'cy.rigger@example.test',
    emailVerified: true,
    role: 'member',
    locale: 'en',
    tenantSlug: 'harbor',
    orgSlug: 'depot',
    restricted: false,
    ...over,
})

function post(body?: string, method = 'POST'): Promise<Response> {
    return markNotificationsReadPOST(
        new Request('http://localhost/api/notifications/read', {
            method,
            headers: { 'content-type': 'application/json' },
            ...(body === undefined ? {} : { body }),
        }),
    )
}

beforeEach(() => {
    for (const fn of Object.values(h)) fn.mockReset()
    h.requireUser.mockResolvedValue(person())
    h.tenantIdForSlug.mockResolvedValue('tenant-harbor')
    h.feed.mockResolvedValue({ items: [], unread: 0 })
    h.markRead.mockResolvedValue(1)
})

describe('notificationsGET', () => {
    // The self-only subject holds for anyone reading their own feed: a person with no standing in the org (the role
    // `none`) still has their own bell.
    test.each([
        ['a member', person()],
        ['a restricted member', person({ role: 'restricted', restricted: true })],
        ['a person with no standing (none)', person({ role: 'none', restricted: true })],
    ])('%s reads their own feed, by their own id', async (_, user) => {
        h.requireUser.mockResolvedValue(user)
        const response = await notificationsGET(new Request('http://localhost/api/notifications'))
        expect(response.status).toBe(200)
        expect(await response.json()).toEqual({ items: [], unread: 0 })
        expect(h.feed).toHaveBeenCalledWith({}, 'tenant-harbor', 'fixture-crew')
    })

    test('a session whose tenant slug names none is a 404, and nothing is read', async () => {
        h.tenantIdForSlug.mockResolvedValue(null)
        expect((await notificationsGET(new Request('http://localhost/api/notifications'))).status).toBe(404)
        expect(h.feed).not.toHaveBeenCalled()
    })

    test('another method is a 405', async () => {
        const response = await notificationsGET(new Request('http://localhost/api/notifications', { method: 'DELETE' }))
        expect(response.status).toBe(405)
        expect(h.feed).not.toHaveBeenCalled()
    })
})

describe('markNotificationsReadPOST', () => {
    test('no body, or a body without ids, marks everything read, by the session user', async () => {
        expect((await post()).status).toBe(200)
        expect((await post('{}')).status).toBe(200)
        expect(h.markRead.mock.calls.map((call) => [call[1], call[2], call[4]])).toEqual([
            ['tenant-harbor', 'fixture-crew', undefined],
            ['tenant-harbor', 'fixture-crew', undefined],
        ])
    })

    test('a list of ids marks those', async () => {
        const response = await post(JSON.stringify({ ids: [ID] }))
        expect(response.status).toBe(200)
        expect(await response.json()).toEqual({ marked: 1 })
        expect(h.markRead.mock.calls[0]?.[4]).toEqual([ID])
    })

    test.each([['"' + ID + '"'], ['{"x":1}'], ['5'], ['null'], ['["nope"]']])(
        'ids that is %s is a 400, never a silent mark-all',
        async (ids) => {
            expect((await post(`{"ids":${ids}}`)).status).toBe(400)
            expect(h.markRead).not.toHaveBeenCalled()
        },
    )

    test('a page on another site is refused before anything runs (the cross-site guard)', async () => {
        const response = await markNotificationsReadPOST(
            new Request('http://localhost/api/notifications/read', {
                method: 'POST',
                headers: { 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' },
                body: '{}',
            }),
        )
        expect(response.status).toBe(403)
        expect(h.requireUser).not.toHaveBeenCalled()
    })

    test('another method is a 405', async () => {
        expect((await post('{}', 'PUT')).status).toBe(405)
        expect(h.markRead).not.toHaveBeenCalled()
    })
})
