import { exportRow } from '../core/personal-data-copy'
import { DEFAULT_PERSONAL_TOKEN_CAP, type PersonalTokenCap } from '../core/personal-token-cap'
import type { PersonalTokenRevokedReason, PersonalTokenRow } from '../db/personal-tokens'

/**
 * The static demo's twin of the `personal_tokens` table and of the token service over it (../server-lib/personal-tokens.ts,
 * safeinsights/sssb#986), in memory (ADR-0006). It keeps the server's rules where a browser can: the label, the expiry,
 * the cap of live tokens and of mints in a day, the list's order and what revoking records. It has no server to present
 * a token to, so no token is ever used (`lastUsedAt` stays null), and it stores no hash: the text it hands back is not
 * kept at all.
 *
 * Imports only the TYPES of the db module, so no database or server code reaches the demo's bundle.
 */

/** The server's `PERSONAL_TOKENS_MAX_LIVE`, mirrored (a test holds the two equal): live tokens per person per team. */
export const DEMO_TOKENS_MAX_LIVE = 25

/** The server's `PERSONAL_TOKENS_MAX_DAILY`, mirrored (a test holds the two equal): mints per person per team per day. */
export const DEMO_TOKENS_MAX_DAILY = 50

/** The server's `PERSONAL_TOKEN_MAX_DAYS`, mirrored (a test holds the two equal): the longest expiry, in days. */
export const DEMO_TOKEN_MAX_DAYS = 366

/** The server's `PERSONAL_TOKENS_LISTED`, mirrored (a test holds the two equal): the most revoked or expired tokens a list holds. */
export const DEMO_TOKENS_LISTED = 100

/** The server's label limit (`PERSONAL_TOKEN_LABEL_MAX`), mirrored. */
const LABEL_MAX = 100
/** Control, format, line and paragraph separator characters: none in a label (the server's rule, mirrored). */
const UNPRINTABLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u

const DAY_MS = 86_400_000

/** A token as the demo keeps it: the server's row, with whose it is and its team's slug. */
export interface DemoToken {
    id: string
    /** Which mint this was in its world: orders tokens made in the same instant. */
    seq: number
    personId: string
    orgSlug: string
    label: string
    createdAt: string
    expiresAt: string | null
    lastUsedAt: null
    revokedAt: string | null
    revokedReason: PersonalTokenRevokedReason | null
}

/** Why a mint was refused: the codes the server answers, which the section shows a reason for. */
export type DemoTokenRefusal = 'invalid-label' | 'invalid-expiry' | 'too-many'

/** A mint refused; the message is the code, as the profile section reads it. */
export class DemoTokenRefusedError extends Error {
    readonly code: DemoTokenRefusal
    constructor(code: DemoTokenRefusal) {
        super(code)
        this.code = code
        this.name = 'DemoTokenRefusedError'
    }
}

/** A label as stored: trimmed, 1 to 100 characters, nothing unprintable; else null (the server's `personalTokenLabel`). */
export function demoTokenLabel(value: unknown): string | null {
    if (typeof value !== 'string') return null
    const label = value.trim()
    if (label === '' || [...label].length > LABEL_MAX || UNPRINTABLE.test(label)) return null
    return label
}

/**
 * The text of the `seq`th token of a world. Deliberately nothing like a real token (`sssb_pat_` and a long hex secret):
 * it reads as fake, holds no entropy, and no secret scanner takes it for a credential.
 */
export function demoTokenText(seq: number): string {
    return `demo-token-${seq}-not-real`
}

/** Whether a token is live at `nowMs`: not revoked, not expired. */
function isLive(token: DemoToken, nowMs: number): boolean {
    return token.revokedAt === null && (token.expiresAt === null || new Date(token.expiresAt).getTime() > nowMs)
}

/**
 * The code the server answers a mint's label and expiry with (`invalid-label`, `invalid-expiry`), or null when both are
 * fine. The server checks them before it asks for a second factor, and so does the demo.
 */
export function checkDemoTokenInput(label: unknown, expiresInDays: unknown): 'invalid-label' | 'invalid-expiry' | null {
    if (demoTokenLabel(label) === null) return 'invalid-label'
    const days = expiresInDays
    if (
        days !== null &&
        (typeof days !== 'number' || !Number.isInteger(days) || days < 1 || days > DEMO_TOKEN_MAX_DAYS)
    ) {
        return 'invalid-expiry'
    }
    return null
}

export interface MintDemoToken {
    personId: string
    orgSlug: string
    label: unknown
    /** A whole number of days from 1 to 366, or null for never. */
    expiresInDays: unknown
    /** The world's now, in milliseconds. */
    nowMs: number
    /** This mint's place in its world: 1 for the first. */
    seq: number
    /**
     * The deployment's cap on the person's live tokens in the team (the identity seam's `personalTokens`, the server's
     * `issuePersonalToken`), at most {@link DEMO_TOKENS_MAX_LIVE}; absent, SSSB's own, refused past it.
     */
    cap?: PersonalTokenCap
}

/**
 * The rows with a new token, its text (shown once), the row, and the tokens the mint revoked to make room under the
 * cap's `revoke-least-recently-used` (reason `cap`; the least recently used first, which in the demo, where no token is
 * ever used, is the earliest made). Throws {@link DemoTokenRefusedError}.
 */
export function mintDemoToken(
    rows: readonly DemoToken[],
    input: MintDemoToken,
): { rows: readonly DemoToken[]; text: string; row: DemoToken; revoked: DemoToken[] } {
    const refused = checkDemoTokenInput(input.label, input.expiresInDays)
    if (refused) throw new DemoTokenRefusedError(refused)
    const label = demoTokenLabel(input.label)!
    const days = input.expiresInDays as number | null
    const cap = input.cap ?? DEFAULT_PERSONAL_TOKEN_CAP
    const maxLive = Math.min(cap.maxLive, DEMO_TOKENS_MAX_LIVE)
    const mine = rows.filter((row) => row.personId === input.personId && row.orgSlug === input.orgSlug)
    const dayAgo = input.nowMs - DAY_MS
    const live = mine.filter((row) => isLive(row, input.nowMs))
    if (
        (cap.onCap === 'refuse' && live.length >= maxLive) ||
        mine.filter((row) => new Date(row.createdAt).getTime() > dayAgo).length >= DEMO_TOKENS_MAX_DAILY
    ) {
        throw new DemoTokenRefusedError('too-many')
    }
    const row: DemoToken = {
        id: `token-${input.seq}`,
        seq: input.seq,
        personId: input.personId,
        orgSlug: input.orgSlug,
        label,
        createdAt: new Date(input.nowMs).toISOString(),
        expiresAt: days === null ? null : new Date(input.nowMs + days * DAY_MS).toISOString(),
        lastUsedAt: null,
        revokedAt: null,
        revokedReason: null,
    }
    // The most recently used first (the server's order: last use, else when it was made; then the later mint), so the
    // ones past the cap, the new token holding its first place, are the least recently used.
    const byRecency = [...live].sort(
        (a, b) => recencyOf(b) - recencyOf(a) || b.createdAt.localeCompare(a.createdAt) || b.seq - a.seq,
    )
    const ending = new Set(cap.onCap === 'revoke-least-recently-used' ? byRecency.slice(maxLive - 1) : [])
    const revoked: DemoToken[] = []
    const next = rows.map((r) => {
        if (!ending.has(r)) return r
        const ended: DemoToken = { ...r, revokedAt: new Date(input.nowMs).toISOString(), revokedReason: 'cap' }
        revoked.push(ended)
        return ended
    })
    return { rows: [...next, row], text: demoTokenText(input.seq), row, revoked }
}

/** When a token was last used, or made if it never was, in milliseconds: what "least recently used" orders by. */
function recencyOf(token: DemoToken): number {
    return new Date(token.lastUsedAt ?? token.createdAt).getTime()
}

/** Revokes the person's own live-or-expired token `id` (reason `owner`); null for any other, as the server answers one way. */
export function revokeDemoToken(
    rows: readonly DemoToken[],
    personId: string,
    id: string,
    nowMs: number,
): { rows: readonly DemoToken[]; row: DemoToken } | null {
    const found = rows.find((row) => row.id === id && row.personId === personId && row.revokedAt === null)
    if (!found) return null
    const row: DemoToken = { ...found, revokedAt: new Date(nowMs).toISOString(), revokedReason: 'owner' }
    return { rows: rows.map((r) => (r === found ? row : r)), row }
}

/**
 * Revokes every live token of the person in one team with `reason` (the server's `revokePersonalTokensInTeam`): an
 * expired one is left as it is. Returns the rows and the tokens it revoked, oldest first.
 */
export function revokeDemoTokensInTeam(
    rows: readonly DemoToken[],
    personId: string,
    orgSlug: string,
    reason: PersonalTokenRevokedReason,
    nowMs: number,
): { rows: readonly DemoToken[]; revoked: DemoToken[] } {
    const revoked: DemoToken[] = []
    const next = rows.map((row) => {
        if (row.personId !== personId || row.orgSlug !== orgSlug || !isLive(row, nowMs)) return row
        const ended: DemoToken = { ...row, revokedAt: new Date(nowMs).toISOString(), revokedReason: reason }
        revoked.push(ended)
        return ended
    })
    return { rows: next, revoked }
}

/** The rows without the person's: their erasure deletes their tokens. */
export function eraseDemoTokens(rows: readonly DemoToken[], personId: string): readonly DemoToken[] {
    return rows.filter((row) => row.personId !== personId)
}

/**
 * A person's tokens as the list shows them (the server's `listPersonalTokens`): every team's, each with its team's
 * name, every live one first then the newest 100 ended ones, newest first within each.
 */
export function listDemoTokens(
    rows: readonly DemoToken[],
    personId: string,
    nowMs: number,
    teamName: (orgSlug: string) => string | null,
): PersonalTokenRow[] {
    const newestFirst = (a: DemoToken, b: DemoToken) => b.createdAt.localeCompare(a.createdAt) || b.seq - a.seq
    const mine = rows.filter((row) => row.personId === personId)
    const live = mine.filter((row) => isLive(row, nowMs)).sort(newestFirst)
    const ended = mine
        .filter((row) => !isLive(row, nowMs))
        .sort(newestFirst)
        .slice(0, DEMO_TOKENS_LISTED)
    return [...live, ...ended].map((row) => ({
        id: row.id,
        orgId: row.orgSlug,
        teamName: teamName(row.orgSlug),
        label: row.label,
        createdAt: row.createdAt,
        expiresAt: row.expiresAt,
        lastUsedAt: row.lastUsedAt,
        revokedAt: row.revokedAt,
        revokedReason: row.revokedReason,
    }))
}

/** A person's tokens as a copy of their data holds them: the server's columns, never the text or a hash. */
export function demoTokenExportRows(rows: readonly DemoToken[], personId: string): Record<string, unknown>[] {
    return rows
        .filter((row) => row.personId === personId)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.seq - b.seq)
        .map((row) =>
            exportRow('personalTokens', {
                org_id: row.orgSlug,
                label: row.label,
                created_at: row.createdAt,
                expires_at: row.expiresAt,
                last_used_at: row.lastUsedAt,
                revoked_at: row.revokedAt,
                revoked_reason: row.revokedReason,
            }),
        )
}
