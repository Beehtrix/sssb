import { MantineProvider } from '@mantine/core'
import { NextIntlClientProvider } from 'next-intl'
import { act, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import enFramework from '../../i18n/messages/en.json'

/**
 * The real accept-invite form with Clerk's hooks replaced: which ticket call it makes for each `__clerk_status`, and
 * that it makes it once. A ticket is single-use, and Clerk's resources change identity as clerk-js loads, so a form that
 * re-ran on that change, or under StrictMode's double effect, would submit the ticket twice and could report an error
 * for an invitation that was accepted. Never run against a real Clerk instance (cutover row `auth-dev`).
 */
const h = vi.hoisted(() => ({
    isLoaded: true,
    signIn: {} as Flow,
    signUp: {} as Flow,
    signedInSessions: [] as Array<{ id: string }>,
    signOut: (() => Promise.resolve()) as (options: { sessionId: string; redirectUrl: string }) => Promise<void>,
}))

interface Flow {
    status: string
    createdSessionId: string | null
    supportedSecondFactors: Array<{ strategy: string; safeIdentifier?: string }>
    secondFactorVerification: { status: string | null } | null
    ticket: ReturnType<typeof vi.fn>
    finalize: ReturnType<typeof vi.fn>
    mfa: Record<
        'verifyTOTP' | 'verifyBackupCode' | 'verifyPhoneCode' | 'verifyEmailCode' | 'sendPhoneCode' | 'sendEmailCode',
        ReturnType<typeof vi.fn>
    >
}

/** A Clerk resource whose ticket call moves it to `afterTicket`, and whose authenticator code `123456` completes it. */
function flow(afterTicket = 'complete'): Flow {
    const resource: Flow = {
        status: 'needs_identifier',
        createdSessionId: null,
        supportedSecondFactors: [],
        secondFactorVerification: null,
        ticket: vi.fn(async () => {
            resource.status = afterTicket
            if (afterTicket === 'complete') resource.createdSessionId = 'sess_1'
            return { error: null }
        }),
        finalize: vi.fn(async () => ({ error: null })),
        mfa: {
            verifyTOTP: vi.fn(async ({ code }: { code: string }) => {
                if (code !== '123456') return { error: { code: 'form_code_incorrect' } }
                resource.status = 'complete'
                resource.createdSessionId = 'sess_1'
                return { error: null }
            }),
            verifyBackupCode: vi.fn(async () => ({ error: { code: 'form_code_incorrect' } })),
            verifyPhoneCode: vi.fn(async () => ({ error: { code: 'form_code_incorrect' } })),
            verifyEmailCode: vi.fn(async () => ({ error: { code: 'form_code_incorrect' } })),
            sendPhoneCode: vi.fn(async () => {
                resource.secondFactorVerification = { status: 'unverified' }
                return { error: null }
            }),
            sendEmailCode: vi.fn(async () => {
                resource.secondFactorVerification = { status: 'unverified' }
                return { error: null }
            }),
        },
    }
    return resource
}

vi.mock('@clerk/nextjs', () => ({
    useClerk: () => ({ client: { signedInSessions: h.signedInSessions }, signOut: h.signOut }),
    useAuth: () => ({ isLoaded: h.isLoaded }),
    useSignIn: () => ({ signIn: h.signIn, fetchStatus: 'idle' }),
    useSignUp: () => ({ signUp: h.signUp, fetchStatus: 'idle' }),
}))

const LABELS = { missingTicket: 'missing', accepting: 'accepting', oneMoment: 'one moment', genericError: 'error' }
let root: Root
let container: HTMLElement
let assign: ReturnType<typeof vi.fn>

beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    h.isLoaded = true
    h.signIn = flow()
    h.signUp = flow()
    h.signedInSessions = []
    h.signOut = () => Promise.resolve()
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    assign = vi.fn()
    vi.stubGlobal('location', { ...window.location, assign })
})
afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.unstubAllGlobals()
})

async function render(props: { ticket: string | null; status?: string | null; redirectTo?: string }): Promise<void> {
    const { RealAcceptInviteForm } = await import('./accept-invite-form')
    await act(async () => {
        root.render(
            <StrictMode>
                <NextIntlClientProvider locale="en" messages={enFramework}>
                    <MantineProvider>
                        <RealAcceptInviteForm
                            redirectTo="/en/dashboard"
                            signInHref="/en/signin"
                            {...props}
                            labels={LABELS}
                        />
                    </MantineProvider>
                </NextIntlClientProvider>
            </StrictMode>,
        )
    })
}

const byId = (testId: string) => container.querySelector(`[data-testid="${testId}"]`) as HTMLElement | null

/** Lets the form's effects and Clerk's fake calls settle. */
async function flush() {
    await act(async () => {
        for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0))
    })
}

async function typeCode(value: string) {
    const field = container.querySelector('input[name="code"]') as HTMLInputElement
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value)
        field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
        byId('second-factor-step')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flush()
}

describe('RealAcceptInviteForm', () => {
    it('signs up with the ticket once, under StrictMode and as the resources change identity, then redirects', async () => {
        await render({ ticket: 't-1', status: 'sign_up' })
        // clerk-js finishes loading: the hooks now hand back new resource objects.
        const before = h.signUp
        h.signUp = flow()
        h.signIn = flow()
        await render({ ticket: 't-1', status: 'sign_up' })
        expect(before.ticket).toHaveBeenCalledTimes(1)
        expect(before.ticket).toHaveBeenCalledWith({ ticket: 't-1' })
        expect(h.signUp.ticket).not.toHaveBeenCalled()
        expect(assign).toHaveBeenCalledWith('/en/dashboard')
    })

    it('waits for Clerk to load before submitting the ticket', async () => {
        h.isLoaded = false
        await render({ ticket: 't-2', status: 'sign_up' })
        expect(h.signUp.ticket).not.toHaveBeenCalled()
        h.isLoaded = true
        await render({ ticket: 't-2', status: 'sign_up' })
        expect(h.signUp.ticket).toHaveBeenCalledTimes(1)
    })

    it('signs in by ticket an invitee who already has an account', async () => {
        await render({ ticket: 't-3', status: 'sign_in' })
        expect(h.signIn.ticket).toHaveBeenCalledWith({ ticket: 't-3' })
        expect(h.signUp.ticket).not.toHaveBeenCalled()
        expect(h.signIn.finalize).toHaveBeenCalledTimes(1)
        expect(assign).toHaveBeenCalledWith('/en/dashboard')
    })

    it('redirects without a ticket call when Clerk already accepted the invitation', async () => {
        await render({ ticket: null, status: 'complete' })
        expect(h.signIn.ticket).not.toHaveBeenCalled()
        expect(h.signUp.ticket).not.toHaveBeenCalled()
        expect(assign).toHaveBeenCalledWith('/en/dashboard')
    })

    it('treats a missing status as a sign-up, and shows the error for one it does not know', async () => {
        await render({ ticket: 't-4' })
        expect(h.signUp.ticket).toHaveBeenCalledTimes(1)
        h.signUp = flow()
        await render({ ticket: 't-5', status: 'something_new' })
        expect(h.signUp.ticket).not.toHaveBeenCalled()
        expect(h.signIn.ticket).not.toHaveBeenCalled()
        expect(container.textContent).toContain('error')
    })
    it('shows the error as an alert, and submits the ticket again once Clerk reloads, when a ticket call throws', async () => {
        const failing = h.signUp
        failing.ticket.mockImplementationOnce(async () => {
            throw new Error('network down')
        })
        await render({ ticket: 't-6', status: 'sign_up' })
        expect(failing.ticket).toHaveBeenCalledTimes(1)
        expect(container.querySelector('[role="alert"]')?.textContent).toBe('error')
        expect(assign).not.toHaveBeenCalled()

        h.isLoaded = false
        await render({ ticket: 't-6', status: 'sign_up' })
        h.isLoaded = true
        await render({ ticket: 't-6', status: 'sign_up' })
        expect(failing.ticket).toHaveBeenCalledTimes(2)
        expect(assign).toHaveBeenCalledWith('/en/dashboard')
        expect(container.querySelector('[role="alert"]')).toBeNull()
    })

    it('shows the error as an alert when finalizing throws', async () => {
        h.signIn.finalize.mockImplementationOnce(async () => {
            throw new Error('network down')
        })
        await render({ ticket: 't-7', status: 'sign_in' })
        expect(container.querySelector('[role="alert"]')?.textContent).toBe('error')
        expect(assign).not.toHaveBeenCalled()
    })
    const HOSTILE = [
        '/\\evil.example/x',
        '/\t/evil.example/x',
        '//evil.example',
        'https://evil.example',
        'javascript:alert(1)',
    ]

    it.each(HOSTILE)('goes to / instead of %j once the ticket is accepted', async (redirectTo) => {
        await render({ ticket: 't-8', status: 'sign_up', redirectTo })
        expect(assign).toHaveBeenCalledWith('/')
        expect(assign).toHaveBeenCalledTimes(1)
    })

    it.each(HOSTILE)('goes to / instead of %j when Clerk had already accepted', async (redirectTo) => {
        await render({ ticket: null, status: 'complete', redirectTo })
        expect(assign).toHaveBeenCalledWith('/')
        expect(assign).toHaveBeenCalledTimes(1)
    })

    describe('an existing account Clerk asks for a second step (safeinsights/sssb#194)', () => {
        it('opens the code step after the ticket, refuses a wrong code in place, and finishes on a right one', async () => {
            h.signIn = flow('needs_second_factor')
            h.signIn.supportedSecondFactors = [{ strategy: 'totp' }, { strategy: 'backup_code' }]
            await render({ ticket: 't-9', status: 'sign_in' })
            await flush()
            expect(byId('second-factor-step')).not.toBeNull()
            expect(container.textContent).toContain(enFramework.auth.secondFactorLeadInvitation)
            expect(byId('second-factor-back')?.textContent).toBe(enFramework.auth.secondFactorBackInvitation)
            expect(assign).not.toHaveBeenCalled()

            await typeCode('000000')
            expect(container.textContent).toContain(enFramework.auth.codeError)
            expect(h.signIn.finalize).not.toHaveBeenCalled()

            await typeCode('123456')
            expect(h.signIn.mfa.verifyTOTP).toHaveBeenCalledTimes(2)
            expect(h.signIn.finalize).toHaveBeenCalledTimes(1)
            expect(assign).toHaveBeenCalledWith('/en/dashboard')
            // The ticket went once, whatever the step did.
            expect(h.signIn.ticket).toHaveBeenCalledTimes(1)
        })

        it('asks a device Clerk does not know for a code too, and sends a texted one for a phone', async () => {
            h.signIn = flow('needs_client_trust')
            h.signIn.supportedSecondFactors = [{ strategy: 'phone_code', safeIdentifier: '+1*******99' }]
            await render({ ticket: 't-10', status: 'sign_in' })
            await flush()
            expect(container.textContent).toContain(enFramework.auth.secondFactorNewDevice)
            expect(h.signIn.mfa.sendPhoneCode).toHaveBeenCalledTimes(1)
            expect(h.signIn.ticket).toHaveBeenCalledTimes(1)
        })

        it('shows the unsupported message for an account that offers no factor SSSB takes a code for', async () => {
            h.signIn = flow('needs_second_factor')
            h.signIn.supportedSecondFactors = [{ strategy: 'passkey' }]
            await render({ ticket: 't-11', status: 'sign_in' })
            await flush()
            expect(byId('second-factor-step')).toBeNull()
            expect(container.querySelector('[role="alert"]')?.textContent).toBe(enFramework.auth.signInUnsupported)
        })

        it('a finalize that fails after the code is tried again without verifying the spent code', async () => {
            h.signIn = flow('needs_second_factor')
            h.signIn.supportedSecondFactors = [{ strategy: 'totp' }]
            h.signIn.finalize.mockResolvedValueOnce({ error: { code: 'failed' } })
            await render({ ticket: 't-12', status: 'sign_in' })
            await flush()
            await typeCode('123456')
            expect(assign).not.toHaveBeenCalled()
            await typeCode('anything')
            expect(h.signIn.mfa.verifyTOTP).toHaveBeenCalledTimes(1)
            expect(h.signIn.finalize).toHaveBeenCalledTimes(2)
            expect(assign).toHaveBeenCalledWith('/en/dashboard')
        })

        it('a code Clerk answers without moving the attempt is refused in place, and finalizes nothing', async () => {
            h.signIn = flow('needs_second_factor')
            h.signIn.supportedSecondFactors = [{ strategy: 'totp' }]
            h.signIn.mfa.verifyTOTP.mockResolvedValueOnce({ error: null })
            await render({ ticket: 't-15', status: 'sign_in' })
            await flush()
            await typeCode('123456')
            expect(container.textContent).toContain(enFramework.auth.codeError)
            expect(h.signIn.finalize).not.toHaveBeenCalled()
        })

        it("opens a fresh step when the new device's code is followed by the account's second factor", async () => {
            h.signIn = flow('needs_client_trust')
            h.signIn.supportedSecondFactors = [{ strategy: 'totp' }]
            const trust = h.signIn
            trust.mfa.verifyTOTP.mockImplementationOnce(async () => {
                trust.status = 'needs_second_factor'
                return { error: null }
            })
            await render({ ticket: 't-16', status: 'sign_in' })
            await flush()
            expect(container.textContent).toContain(enFramework.auth.secondFactorNewDevice)
            await typeCode('111111')
            expect(container.textContent).toContain(enFramework.auth.secondFactorLeadInvitation)
            await typeCode('123456')
            expect(trust.mfa.verifyTOTP).toHaveBeenCalledTimes(2)
            expect(assign).toHaveBeenCalledWith('/en/dashboard')
        })

        it('leaves the step for the unsupported message when a code moves the attempt to a status it cannot finish', async () => {
            h.signIn = flow('needs_second_factor')
            h.signIn.supportedSecondFactors = [{ strategy: 'totp' }]
            const attempt = h.signIn
            attempt.mfa.verifyTOTP.mockImplementationOnce(async () => {
                attempt.status = 'needs_new_password'
                return { error: null }
            })
            await render({ ticket: 't-17', status: 'sign_in' })
            await flush()
            await typeCode('123456')
            expect(byId('second-factor-step')).toBeNull()
            expect(container.querySelector('[role="alert"]')?.textContent).toBe(enFramework.auth.signInUnsupported)
        })

        it('goes straight to the sign-in page when the client no longer holds the session a failed finalize left', async () => {
            h.signIn = flow('needs_second_factor')
            h.signIn.supportedSecondFactors = [{ strategy: 'totp' }]
            h.signIn.finalize.mockResolvedValueOnce({ error: { code: 'failed' } })
            h.signedInSessions = []
            const signOut = vi.fn(async () => {})
            h.signOut = signOut
            await render({ ticket: 't-18', status: 'sign_in' })
            await flush()
            await typeCode('123456')
            await act(async () => byId('second-factor-back')!.click())
            await flush()
            expect(signOut).not.toHaveBeenCalled()
            expect(assign).toHaveBeenCalledWith('/en/signin')
        })

        it('goes back to the sign-in page, never submitting the ticket again', async () => {
            h.signIn = flow('needs_second_factor')
            h.signIn.supportedSecondFactors = [{ strategy: 'totp' }]
            await render({ ticket: 't-13', status: 'sign_in' })
            await flush()
            await act(async () => byId('second-factor-back')!.click())
            await flush()
            expect(assign).toHaveBeenCalledWith('/en/signin')
            expect(h.signIn.ticket).toHaveBeenCalledTimes(1)
        })

        it('signs out the session a failed finalize left before going back', async () => {
            h.signIn = flow('needs_second_factor')
            h.signIn.supportedSecondFactors = [{ strategy: 'totp' }]
            h.signIn.finalize.mockResolvedValueOnce({ error: { code: 'failed' } })
            h.signedInSessions = [{ id: 'sess_1' }]
            const signOut = vi.fn(async () => {})
            h.signOut = signOut
            await render({ ticket: 't-14', status: 'sign_in' })
            await flush()
            await typeCode('123456')
            await act(async () => byId('second-factor-back')!.click())
            await flush()
            expect(signOut).toHaveBeenCalledWith({ sessionId: 'sess_1', redirectUrl: '/en/signin' })
            expect(assign).not.toHaveBeenCalled()
        })
    })
})
