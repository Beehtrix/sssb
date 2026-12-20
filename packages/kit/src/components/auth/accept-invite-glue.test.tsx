import { MantineProvider } from '@mantine/core'
import { NextIntlClientProvider } from 'next-intl'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import enFramework from '../../i18n/messages/en.json'
import { DemoFillContext, type DemoFillProps } from '../demo-fill/context'
import { AcceptInviteGlue } from './accept-invite-glue'

/**
 * The simulated accept page opens the sign-in's code step when the route says the invited address is an account
 * with a second factor (safeinsights/sssb#194), as the real ticket form does, and posts the code with the same body.
 */

const unmounts: Array<() => void> = []
const assign = vi.fn()
beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    assign.mockReset()
    vi.stubGlobal('location', { ...window.location, assign })
})
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
    vi.unstubAllGlobals()
})

const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status })

/** What the simulated host's demo fill was asked for, by the fields that rendered it. */
const filled: DemoFillProps['secret'][] = []
const fillHost = {
    Control: ({ secret }: DemoFillProps) => {
        filled.push(secret)
        return null
    },
    kinds: new Set(['authenticator-code', 'backup-code'] as const),
    saving: new Set<never>(),
}

async function rendered(): Promise<HTMLDivElement> {
    filled.length = 0
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    await act(async () => {
        root.render(
            <NextIntlClientProvider locale="en" messages={enFramework}>
                <MantineProvider>
                    <DemoFillContext.Provider value={fillHost}>
                        <AcceptInviteGlue
                            locale="en"
                            state={{
                                kind: 'valid',
                                inviteId: 'invite-one',
                                orgName: 'Harbor',
                                role: 'member',
                                email: 'a@b.test',
                            }}
                        />
                    </DemoFillContext.Provider>
                </MantineProvider>
            </NextIntlClientProvider>,
        )
    })
    unmounts.push(() => root.unmount())
    return container
}

async function type(container: HTMLDivElement, selector: string, value: string): Promise<void> {
    const input = container.querySelector<HTMLInputElement>(selector)!
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
        input.dispatchEvent(new Event('input', { bubbles: true }))
    })
}

async function submit(container: HTMLDivElement, selector: string): Promise<void> {
    await act(async () => container.querySelector<HTMLFormElement>(selector)!.requestSubmit())
}

async function acceptAsAda(container: HTMLDivElement): Promise<void> {
    await type(container, '[data-testid="accept-name"]', 'Ada Keeper')
    await submit(container, 'form')
}

describe('AcceptInviteGlue, an existing account with a second factor', () => {
    it('opens the code step, and posts the code with the invitation; a taken code lands on the dashboard', async () => {
        const fetch = vi
            .fn()
            .mockResolvedValueOnce(
                answer(401, {
                    status: 'needs-second-factor',
                    factors: ['authenticator', 'backup'],
                    personId: 'fixture-lead',
                }),
            )
            .mockResolvedValueOnce(answer(200, { ok: true }))
        vi.stubGlobal('fetch', fetch)
        const container = await rendered()
        await acceptAsAda(container)
        expect(container.querySelector('[data-testid="second-factor-step"]')).not.toBeNull()
        // The demo fill types the invited account's code: no session is theirs yet, and one in the browser may be
        // someone else's (the inviter's).
        expect(filled.at(-1)).toEqual({ kind: 'authenticator-code', person: 'fixture-lead' })
        expect(assign).not.toHaveBeenCalled()

        await type(container, 'input[name="code"]', '123456')
        await submit(container, '[data-testid="second-factor-step"]')
        expect(JSON.parse(fetch.mock.calls[1]![1].body as string)).toEqual({
            inviteId: 'invite-one',
            name: 'Ada Keeper',
            locale: 'en',
            code: '123456',
            kind: 'authenticator',
        })
        expect(assign).toHaveBeenCalledWith('/en/dashboard')
    })

    it('returns to the form, saying so, after too many wrong codes', async () => {
        const fetch = vi
            .fn()
            .mockResolvedValueOnce(answer(401, { status: 'needs-second-factor', factors: ['authenticator'] }))
            .mockResolvedValueOnce(answer(429, { status: 'refused', reason: 'too-many-attempts' }))
        vi.stubGlobal('fetch', fetch)
        const container = await rendered()
        await acceptAsAda(container)
        await type(container, 'input[name="code"]', '000000')
        await submit(container, '[data-testid="second-factor-step"]')
        expect(container.querySelector('[data-testid="second-factor-step"]')).toBeNull()
        expect(container.querySelector('[role="alert"]')?.textContent).toBe(enFramework.acceptInvite.tooManyAttempts)
    })

    it('shows the generic error for any other refusal, with no code step', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(answer(403, { error: 'forbidden' })))
        const container = await rendered()
        await acceptAsAda(container)
        expect(container.querySelector('[data-testid="second-factor-step"]')).toBeNull()
        expect(container.querySelector('[role="alert"]')?.textContent).toBe(enFramework.acceptInvite.acceptError)
    })

    it('leaves the code step for the form when the invitation is refused meanwhile, not as a wrong code', async () => {
        const fetch = vi
            .fn()
            .mockResolvedValueOnce(answer(401, { status: 'needs-second-factor', factors: ['authenticator'] }))
            .mockResolvedValueOnce(answer(403, { error: 'unknown invite' }))
        vi.stubGlobal('fetch', fetch)
        const container = await rendered()
        await acceptAsAda(container)
        await type(container, 'input[name="code"]', '123456')
        await submit(container, '[data-testid="second-factor-step"]')
        expect(container.querySelector('[data-testid="second-factor-step"]')).toBeNull()
        expect(container.querySelector('[role="alert"]')?.textContent).toBe(enFramework.acceptInvite.acceptError)
    })
})
