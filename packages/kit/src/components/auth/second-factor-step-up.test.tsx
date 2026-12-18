import { MantineProvider } from '@mantine/core'
import axe from 'axe-core'
import { NextIntlClientProvider } from 'next-intl'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import enFramework from '../../i18n/messages/en.json'
import esFramework from '../../i18n/messages/es.json'
import type { SecondFactorChallenge, SecondFactorOutcome, SecondFactorProof } from '../../ports/second-factor'
import { stepUpOf, useSecondFactorStepUp } from './second-factor-step-up'

/**
 * The step-up before a sensitive action (safeinsights/sssb#421): a call answered 403 `second-factor-step-up` asks the
 * person for a code over `client.verify()` in a dialog, and once it is taken, makes the call once more. Mantine's modal
 * renders into `document.body`, so the dialog is found there.
 */
const STEP_UP = { error: 'second-factor-step-up', maxAgeMinutes: 10 }
const stepUp = (extra: Record<string, unknown> = {}) => Response.json({ ...STEP_UP, ...extra }, { status: 403 })
const ok = () => Response.json({ ok: true })

/** A `verify` that asks for a code and takes `good`, refusing anything else as a wrong code. */
function verifier(good = '123456') {
    const confirm = vi.fn(async (proof: SecondFactorProof): Promise<SecondFactorOutcome<void>> =>
        proof.code === good ? { status: 'done', value: undefined } : { status: 'refused', reason: 'invalid-code' },
    )
    const cancel = vi.fn()
    const challenge: SecondFactorChallenge<void> = { status: 'confirm', needs: ['code'], confirm, cancel }
    return { verify: vi.fn(async () => challenge), confirm, cancel }
}

const unmounts: Array<() => void> = []
beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
    document.body.innerHTML = ''
})

async function render(
    client: { verify: () => Promise<SecondFactorChallenge<void>> },
    locale: 'en' | 'es' = 'en',
    signInAgain?: () => Promise<boolean | void>,
) {
    let run: ((call: () => Promise<Response>) => Promise<Response>) | undefined
    function Harness() {
        const stepUp = useSecondFactorStepUp(client, { securityHref: '/en/security', signInAgain })
        run = stepUp.run
        return <>{stepUp.dialog}</>
    }
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    await act(async () =>
        root.render(
            <NextIntlClientProvider locale={locale} messages={locale === 'en' ? enFramework : esFramework}>
                <MantineProvider>
                    <Harness />
                </MantineProvider>
            </NextIntlClientProvider>,
        ),
    )
    unmounts.push(() => root.unmount())
    return { run: (call: () => Promise<Response>) => run!(call) }
}

const byId = (testId: string) => document.body.querySelector(`[data-testid="${testId}"]`) as HTMLElement | null

/** Lets React render what the open promise set, without settling it. */
async function flush() {
    await act(async () => {
        for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0))
    })
}

async function typeCode(value: string) {
    const field = byId('confirm-identity-code') as HTMLInputElement
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value)
        field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
        byId('confirm-identity')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flush()
}

describe('the step-up dialog', () => {
    it('passes every other answer through untouched, and asks for nothing', async () => {
        const client = verifier()
        const { run } = await render(client)
        for (const answer of [
            ok(),
            Response.json({ error: 'forbidden' }, { status: 403 }),
            new Response('x', { status: 403 }),
        ]) {
            expect(await run(async () => answer)).toBe(answer)
        }
        expect(client.verify).not.toHaveBeenCalled()
        expect(byId('confirm-identity')).toBeNull()
    })

    it('asks for a code, refuses a wrong one in place, and makes the call once more after a right one', async () => {
        const client = verifier()
        const { run } = await render(client)
        const call = vi.fn<() => Promise<Response>>().mockResolvedValueOnce(stepUp()).mockResolvedValueOnce(ok())
        const answered = run(call)
        await flush()
        expect(client.verify).toHaveBeenCalledTimes(1)
        expect(byId('confirm-identity')).not.toBeNull()
        await typeCode('000000')
        expect(byId('confirm-identity-error')?.textContent).toBe(enFramework.auth.confirmIdentityError)
        expect(call).toHaveBeenCalledTimes(1)
        await typeCode('123456')
        const response = await answered
        expect(await response.json()).toEqual({ ok: true })
        expect(call).toHaveBeenCalledTimes(2)
    })

    it('retries once only: a second refusal comes back to the caller, never another dialog', async () => {
        const client = verifier()
        const { run } = await render(client)
        const second = stepUp()
        const call = vi.fn<() => Promise<Response>>().mockResolvedValueOnce(stepUp()).mockResolvedValueOnce(second)
        const answered = run(call)
        await flush()
        await typeCode('123456')
        expect(await answered).toBe(second)
        expect(call).toHaveBeenCalledTimes(2)
        expect(client.verify).toHaveBeenCalledTimes(1)
    })

    it('a session older than the authenticator app is told to sign in again, asked for no code, and not retried', async () => {
        const client = verifier()
        const { run } = await render(client)
        const first = stepUp({ enrol: false, signInAgain: true })
        const call = vi.fn<() => Promise<Response>>().mockResolvedValueOnce(first)
        const answered = run(call)
        await flush()
        expect(byId('second-factor-step-up-sign-in-again')?.textContent).toBe(enFramework.auth.stepUpSignInAgainLead)
        expect(client.verify).not.toHaveBeenCalled()
        expect(byId('confirm-identity')).toBeNull()
        const close = [...document.body.querySelectorAll('button')].find(
            (button) => button.textContent === enFramework.auth.stepUpClose,
        )!
        await act(async () => close.click())
        expect(await answered).toBe(first)
        expect(call).toHaveBeenCalledTimes(1)
    })

    it('offers no sign-out of its own when the host gives none', async () => {
        const { run } = await render(verifier())
        void run(vi.fn<() => Promise<Response>>().mockResolvedValueOnce(stepUp({ signInAgain: true })))
        await flush()
        expect(byId('second-factor-step-up-sign-in-again')).not.toBeNull()
        expect(byId('second-factor-step-up-sign-in-again-action')).toBeNull()
    })

    it("offers the host's sign-out and sign-in again, and offers it again when it could not (safeinsights/sssb#956)", async () => {
        const signInAgain = vi.fn<() => Promise<boolean>>().mockResolvedValueOnce(false).mockResolvedValueOnce(true)
        const { run } = await render(verifier(), 'en', signInAgain)
        void run(vi.fn<() => Promise<Response>>().mockResolvedValueOnce(stepUp({ signInAgain: true })))
        await flush()
        const action = byId('second-factor-step-up-sign-in-again-action')!
        expect(action.textContent).toBe(enFramework.auth.stepUpSignInAgainAction)
        await act(async () => action.click())
        await flush()
        expect(signInAgain).toHaveBeenCalledTimes(1)
        // It could not: the button is offered again, not left spinning.
        expect(byId('second-factor-step-up-sign-in-again-action')?.hasAttribute('data-loading')).toBe(false)
        await act(async () => byId('second-factor-step-up-sign-in-again-action')!.click())
        await flush()
        expect(signInAgain).toHaveBeenCalledTimes(2)
    })

    it('a cancel ends it with the refusal, calls nothing again, and cancels the check', async () => {
        const client = verifier()
        const { run } = await render(client)
        const first = stepUp()
        const call = vi.fn<() => Promise<Response>>().mockResolvedValueOnce(first)
        const answered = run(call)
        await flush()
        await act(async () => byId('confirm-identity-cancel')!.click())
        expect(await answered).toBe(first)
        expect(call).toHaveBeenCalledTimes(1)
        expect(client.cancel).toHaveBeenCalledTimes(1)
    })

    it('sends a person with nothing set up to the security page, and calls nothing again', async () => {
        const client = verifier()
        const { run } = await render(client)
        const first = stepUp({ enrol: true })
        const call = vi.fn<() => Promise<Response>>().mockResolvedValueOnce(first)
        const answered = run(call)
        await flush()
        expect(client.verify).not.toHaveBeenCalled()
        expect(byId('second-factor-step-up-enrol')?.getAttribute('href')).toBe('/en/security')
        const close = [...document.body.querySelectorAll('button')].find(
            (button) => button.textContent === enFramework.auth.stepUpClose,
        )!
        await act(async () => close.click())
        expect(await answered).toBe(first)
        expect(call).toHaveBeenCalledTimes(1)
    })

    it('says it could not check when the check cannot start, and ends with the refusal', async () => {
        const { run } = await render({ verify: async () => ({ status: 'refused', reason: 'failed' }) })
        const first = stepUp()
        const answered = run(async () => first)
        await flush()
        expect(byId('second-factor-step-up-failed')?.textContent).toBe(enFramework.auth.stepUpFailed)
        const close = [...document.body.querySelectorAll('button')].find(
            (button) => button.textContent === enFramework.auth.stepUpClose,
        )!
        await act(async () => close.click())
        expect(await answered).toBe(first)
    })

    it('a code still being checked when its dialog was cancelled settles nothing in a later dialog', async () => {
        let answer: (outcome: SecondFactorOutcome<void>) => void = () => {}
        const slow = {
            verify: vi.fn(async (): Promise<SecondFactorChallenge<void>> => ({
                status: 'confirm',
                needs: ['code'],
                confirm: () => new Promise<SecondFactorOutcome<void>>((resolve) => (answer = resolve)),
                cancel: () => {},
            })),
        }
        const { run } = await render(slow)
        const first = stepUp()
        const firstRun = run(async () => first)
        await flush()
        await typeCode('123456')
        // The step's own cancel waits while the code is checked; the dialog's close does not.
        const closeX = document.body.querySelector(
            `button[aria-label="${enFramework.auth.stepUpClose}"]`,
        ) as HTMLElement
        await act(async () => closeX.click())
        expect(await firstRun).toBe(first)
        const second = vi.fn<() => Promise<Response>>().mockResolvedValue(stepUp())
        void run(second)
        await flush()
        // The first dialog's code is taken now, after it closed: the second dialog stays open, and nothing is retried.
        await act(async () => answer({ status: 'done', value: undefined }))
        await flush()
        expect(second).toHaveBeenCalledTimes(1)
        expect(byId('confirm-identity')).not.toBeNull()
        expect(byId('confirm-identity-error')).toBeNull()
    })

    it('ends with the refusal when the component goes away with the dialog open', async () => {
        const { run } = await render(verifier())
        const first = stepUp()
        const answered = run(async () => first)
        await flush()
        for (const unmount of unmounts.splice(0)) act(unmount)
        expect(await answered).toBe(first)
    })

    it('says it could not check when the check never starts, and frees the next call', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout'] })
        try {
            const never = { verify: () => new Promise<SecondFactorChallenge<void>>(() => {}) }
            const { run } = await render(never)
            const first = stepUp()
            const answered = run(async () => first)
            await act(async () => {
                await vi.advanceTimersByTimeAsync(30_000)
            })
            expect(byId('second-factor-step-up-failed')).not.toBeNull()
            const close = [...document.body.querySelectorAll('button')].find(
                (button) => button.textContent === enFramework.auth.stepUpClose,
            )!
            await act(async () => close.click())
            expect(await answered).toBe(first)
        } finally {
            vi.useRealTimers()
        }
    })

    it('has no axe violations open, in both languages', async () => {
        for (const locale of ['en', 'es'] as const) {
            const { run } = await render(verifier(), locale)
            void run(async () => stepUp())
            await flush()
            const results = await axe.run(document.body, { rules: { region: { enabled: false } } })
            expect(results.violations.map((v) => v.id)).toEqual([])
            for (const unmount of unmounts.splice(0)) act(unmount)
            document.body.innerHTML = ''
        }
    })
})

describe('stepUpOf', () => {
    it('reads only a 403 that names the step-up, and leaves the body readable', async () => {
        expect(await stepUpOf(stepUp())).toEqual({ enrol: false, signInAgain: false })
        expect(await stepUpOf(stepUp({ enrol: true }))).toEqual({ enrol: true, signInAgain: false })
        expect(await stepUpOf(stepUp({ signInAgain: true }))).toEqual({ enrol: false, signInAgain: true })
        // Only `true` itself: a string, a number or anything truthy is not the flag.
        expect(await stepUpOf(stepUp({ signInAgain: 'true' }))).toEqual({ enrol: false, signInAgain: false })
        expect(await stepUpOf(Response.json(STEP_UP, { status: 401 }))).toBeNull()
        expect(await stepUpOf(Response.json({ error: 'forbidden' }, { status: 403 }))).toBeNull()
        expect(await stepUpOf(new Response('not json', { status: 403 }))).toBeNull()
        const answer = stepUp()
        await stepUpOf(answer)
        expect(await answer.json()).toEqual(STEP_UP)
    })
})
