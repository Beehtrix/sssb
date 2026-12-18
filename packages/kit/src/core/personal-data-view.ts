/**
 * What the personal-data screens show (safeinsights/sssb#101, ADR-0016 decision 8): plain data, built on the server
 * from the request table (`@sssb/kit/server-lib/personal-data-views`) and handed to router-agnostic screens, which
 * hold no fetch and no navigation. Instants are ISO-8601 strings. Pure types: nothing here reads a database.
 *
 * The states are those of `PERSONAL_DATA_REQUEST_STATES` (`@sssb/kit/db/personal-data`), narrowed to the ones each
 * view can meet; `server-lib/personal-data-views.ts` checks the two agree.
 */

/** An erasure the person asked for, or an operator started, as the person sees it. */
export interface PersonalDataSelfErase {
    requestId: string
    /** `requested` waits for an operator's approval; `held` runs at `holdUntil`; `paused` waits for an operator. */
    state: 'requested' | 'held' | 'paused' | 'running' | 'settling' | 'blocked'
    /** The day the hold ends, when `held`. */
    holdUntil: string | null
    /** Whether the person may cancel it: they started it, and it is still `requested` or `held`. */
    canCancel: boolean
}

/** The person's latest copy of their data, as they see it. */
export interface PersonalDataSelfExport {
    requestId: string
    /** `done` is ready to download until `expiresAt`; `blocked` is too large or failed (see `tooLarge`). */
    state: 'requested' | 'running' | 'done' | 'blocked' | 'cancelled' | 'expired'
    expiresAt: string | null
    /** Whether it was `blocked` for being larger than the deployment's size bound. */
    tooLarge: boolean
}

/** Everything the profile's "Your data" section needs to know about the signed-in person. */
export interface PersonalDataSelfView {
    /** The account's address, which an erasure is confirmed by typing in full. */
    email: string
    offers: {
        /** The app lets people ask for a copy (`policy.selfExport`) and has storage to keep it in. */
        export: boolean
        /** `none`: no erase button; `request`: the person asks and an operator approves; `immediate`: it is held. */
        erase: 'immediate' | 'request' | 'none'
        holdDays: number
    }
    erase: PersonalDataSelfErase | null
    export: PersonalDataSelfExport | null
}

/** One open request in the operators' list. */
export interface PersonalDataOperatorRow {
    requestId: string
    kind: 'erase' | 'export'
    state: string
    /** The first of the person's addresses on the request, or null once it names nobody. */
    email: string | null
    holdUntil: string | null
    /** The code an operator or team admin paused it with. */
    pauseReason: string | null
    /** The code of the last failure or block (`export.too-large`, `step-3.auth`): never a message. */
    lastError: string | null
    createdAt: string
    /** Which actions the operator's buttons offer: `approve` for `requested`, `pause` for `requested` and `held`, etc. */
    actions: readonly ('approve' | 'pause' | 'resume' | 'cancel')[]
}

/** A person an operator found by address. */
export interface PersonalDataPersonFound {
    userId: string
    name: string | null
    emails: readonly string[]
    /** Whether the person has an open request of each kind already. */
    openErase: boolean
    openExport: boolean
}

/** The request a team admin is asked about from a held notice. */
export interface PersonalDataHeldNotice {
    requestId: string
    /** The person, by the address their team's member list shows. */
    email: string
    /** The day the hold ends. */
    holdUntil: string
}

/** The agreement acceptances kept under one erased person's evidence pseudonym, found by the address they give. */
export interface PersonalDataAcceptanceHit {
    pseudonym: string
    acceptances: readonly { agreementId: string; version: number; acceptedAt: string }[]
}

/** The codes an operator or team admin may pause with: short, a-z 0-9 and `.`, `_`, `-`, as the service takes them. */
export const PERSONAL_DATA_PAUSE_REASONS = ['handover', 'legal-hold', 'dispute', 'other'] as const
export type PersonalDataPauseReason = (typeof PERSONAL_DATA_PAUSE_REASONS)[number]

/**
 * Why an operator erases a person the identity provider does not hold (safeinsights/sssb#400), recorded on the request's
 * `-requested` event: someone invited who never signed up, an outside sender of inbound mail, or another reason. Codes,
 * as the service takes them, never free text. An account deleted at the provider directly is not among them: an erasure
 * by address leaves everything keyed by the account's id, so that case waits for an erasure by the old id
 * (safeinsights/sssb#804).
 */
export const PERSONAL_DATA_NO_ACCOUNT_REASONS = ['invitee', 'inbound-sender', 'other'] as const
export type PersonalDataNoAccountReason = (typeof PERSONAL_DATA_NO_ACCOUNT_REASONS)[number]

/**
 * Whether `value` is an address an erasure without an account can be opened by: one `@` with something either side, no
 * white space, at most 254 characters, as the service checks it after trimming and lower-casing. The operators' route
 * answers 400 to anything else.
 */
export function isErasableAddress(value: string): boolean {
    return value.length > 0 && value.length <= 254 && /^[^\s@]+@[^\s@]+$/.test(value)
}
