import { loadAppMessages } from '@sssb/app-config/messages'
import { NextIntlClientProvider } from 'next-intl'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import { inboundSender, simulatedSenderVerdict } from '../core/inbound-email'
import enFramework from '../i18n/messages/en.json'
import { mergeMessages } from '../i18n/messages'
import type { DemoInboundContext, DemoWorldOptions } from './contracts'
import { useDemoWorld } from './world'

/**
 * The static demo's intake hands a handler who the mail is from by the server's rule (`inboundSender`,
 * @sssb/kit/core/inbound-email, which the server's `intakeInboundEmail` calls too): `fromEmail` only for an authenticated
 * plain address, `claimedFrom` always, and `senderAuthenticated`. The Simulator's verdict is the server compose route's:
 * signed by the `From` domain, unless composed as not.
 */

type World = ReturnType<typeof useDemoWorld>

async function renderWorld(options: DemoWorldOptions): Promise<{ current: World }> {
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
})

/** Each `From`, and whether the compose marks it authenticated. */
const CASES: [string, boolean][] = [
    ['Ada Lead <ada.lead@example.test>', true],
    ['ADA.LEAD@Example.Test', true],
    ['ada.lead@example.test', false],
    // A quoted local part that normalizing unquotes into a member's address: never that member.
    ['vic"x"tim@example.test', true],
    // Two mailboxes, or a comment: no plain address.
    ['ada.lead@example.test, mallory@evil.test', true],
    ['ada.lead@example.test (Ada)', true],
    // A display name that looks like a member's address: the sender is the address in brackets, whoever it names.
    ['"ada.lead@example.test" <mallory@evil.test>', true],
]

describe("the demo's inbound intake", () => {
    it.each(CASES)("hands the handler the server's sender for %s (authenticated: %s)", async (from, authenticated) => {
        const seen: DemoInboundContext[] = []
        const world = await renderWorld({
            inboundHandlers: {
                note: (ctx) => {
                    seen.push(ctx)
                    return { status: 'unmatched', reason: 'recorded' }
                },
            },
        })
        act(() =>
            world.current.composeInbound({
                from,
                tenantSlug: 'harbor',
                orgSlug: 'depot',
                handler: 'note',
                subject: 's',
                body: 'b',
                senderAuthenticated: authenticated,
            }),
        )
        expect(seen).toHaveLength(1)
        const { fromEmail, claimedFrom, senderAuthenticated } = seen[0]!
        expect({ fromEmail, claimedFrom, senderAuthenticated }).toEqual(
            inboundSender(from, authenticated ? simulatedSenderVerdict(from) : null),
        )
        // The row keeps what the message claims, as the server's does.
        expect(world.current.inbound[0]!.fromEmail).toBe(claimedFrom)
    })

    it('authenticates a plain address the compose marks as signed, and no other', async () => {
        const expected = CASES.map(([from, authenticated]) =>
            inboundSender(from, authenticated ? simulatedSenderVerdict(from) : null),
        )
        expect(expected.map((sender) => sender.fromEmail)).toEqual([
            'ada.lead@example.test',
            'ada.lead@example.test',
            null,
            null,
            null,
            null,
            'mallory@evil.test',
        ])
    })
})
