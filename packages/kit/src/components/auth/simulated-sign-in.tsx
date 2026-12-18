'use client'

import { sameOriginPath } from '../../core/same-origin-path'
import type { AuthRefusal } from '../../ports/auth'
import { AccountRefused } from './account-refused'
import { PeoplePicker, pickerChallenge, type PickerPerson } from './people-picker'

/**
 * The sign-in page's two client halves in simulated mode, shipped in the kit so an app's sign-in page renders them
 * rather than carrying copies (safeinsights/sssb#114). They talk to the routes the app mounts from SSSB's handlers:
 * `/api/auth/dev-signin` (`devSignInPOST`, `@sssb/kit/server-lib/simulated-session-handlers`) and `/api/auth/signout`
 * (`signOutPOST`, `@sssb/kit/server-lib/session-handlers`). Real mode renders the identity provider's own forms instead
 * (`@sssb/kit/adapters/real/sign-in-form`, `@sssb/kit/adapters/real/account-refused-form`).
 */

/** POSTs a sign-in to the dev sign-in route: a person, and the code of their second factor when it asked for one. */
function signIn(body: Record<string, string>): Promise<Response> {
    return fetch('/api/auth/dev-signin', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
    })
}

/**
 * The simulated-mode sign-in: pick a person, give the code of their second factor when they have one, and land on
 * `returnTo` when it is a path on this origin (else `/`).
 */
export function SimulatedSignInPicker({ people, returnTo }: { people: PickerPerson[]; returnTo: string }) {
    function land(): true {
        window.location.assign(sameOriginPath(returnTo) ?? '/')
        return true
    }
    return (
        <PeoplePicker
            people={people}
            // `false` (or a rejection) tells the picker the sign-in failed, so its spinner clears; a challenge shows the
            // second step.
            onPick={async (personId) => {
                const response = await signIn({ personId })
                if (response.ok) return land()
                return pickerChallenge(await response.json().catch(() => null)) ?? false
            }}
            onVerify={async (personId, kind, code) => {
                const response = await signIn({ personId, code, kind })
                if (response.ok) return land()
                return response.status === 429 ? 'too-many-attempts' : false
            }}
        />
    )
}

/**
 * A refused sign-in in simulated mode: the person chose to sign out, so end their session through the app's sign-out
 * route, then show the sign-in page again.
 */
export function SimulatedAccountRefused({ reason }: { reason: AuthRefusal['reason'] }) {
    return (
        <AccountRefused
            reason={reason}
            onSignOut={() =>
                fetch('/api/auth/signout', { method: 'POST', headers: { 'content-type': 'application/json' } }).then(
                    (response) => {
                        if (!response.ok) return false
                        window.location.reload()
                        return true
                    },
                )
            }
        />
    )
}
