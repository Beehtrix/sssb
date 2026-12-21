import { createHash, randomBytes, randomInt } from 'node:crypto'
import { isIP } from 'node:net'
import { auth, db } from '../adapters/index'
import { currentInstant } from '../db/family'
import { authSettings } from '../adapters/auth-tenancy'
import {
    claimDeviceLogin,
    claimDeviceLoginIn,
    decideDeviceLogin as decideRow,
    findWaitingDeviceLogin,
    hitDeviceLoginRate,
    hitDeviceLoginRateWithin,
    insertDeviceLogin,
    pollDeviceLoginRow,
} from '../db/device-logins'
import { orgIdentityForId } from '../db/org-lookup'
import { tenantIdForSlug } from '../db/tenant-lookup'
import {
    type IssuedPersonalToken,
    PERSONAL_TOKEN_MAX_DAYS,
    issueToken,
    personalTokenLabel,
} from './personal-token-issue'

/**
 * The device login (safeinsights/sssb#108, phase 3; OAuth's device authorization grant, RFC 8628): a CLI on a machine
 * with no browser it can reach (over SSH, in a sandbox) asks the app for a device code and a short user code, tells the
 * person to open the app's device page and type the user code, and polls with the device code until the person, from
 * their own session, approves (a personal API token comes back) or denies. The routes are
 * `@sssb/kit/server-lib/device-login-handlers`'s; the page's screen `@sssb/kit/components/cli-login/device-approval`.
 *
 * THE CODES. The device code, `sssb_dvc_<tenant>_<secret>` (the tenant's id in 32 hex digits, 32 random bytes in 64),
 * is the CLI's secret: whoever holds it collects the token. The user code is eight letters from RFC 8628's consonant
 * alphabet (`BCDF-GHJK`), shown to the person to type: 20^8 of them, live ten minutes, and the page's lookups are capped
 * per person. Both are stored as SHA-256s only.
 *
 * AGAINST PHISHING (RFC 8628 5.4). Someone can start a request and send the person its user code. So the person types
 * the code on the page themselves: SSSB hands out no link that carries it (no `verification_uri_complete`), and the
 * page reads none from its address. The page shows what the CLI calls itself and when it asked, and that approving
 * gives it a token that acts as them; approving asks for a recent second factor where the deployment requires one.
 *
 * THE TENANT. A request is its tenant's from the start, so every row sits under the tenant's row-level security: the CLI
 * names the tenant (`tenant`, its slug), or, when it does not, the deployment's fixed tenancy's, else its only tenant;
 * with several and none named the request is refused (`unknown-tenant`). The person's session must be in that tenant
 * for the page to find the code.
 *
 * RATE. By network: the CLI's IPv4 address, or its IPv6 /64, by `clientAddress`. A request's polls are held by its own
 * interval (`slow_down` past it); polls of codes that name no request, at 120 a minute per IPv4 address or IPv6 /48 in
 * the tenant. Requests: 30 a minute per network (with a backstop of 300 waiting), and 120 a minute per IPv6 /48 of the
 * ones its networks let through; a NAT's or a /48's holders share those rates. Each count is a row of
 * `device_login_rates` the tick's sweep deletes: the /48 is read before the /64 is counted, so a request the /48 is full
 * for writes none for its /64, and one holder of a /48 adds about 122 rows a minute at most. No ceiling of waiting requests is shared across known networks. A request from an address the server cannot know
 * (`clientAddress` is `undefined` off `SssbApp`'s distribution) has no network: its polls are held by its interval,
 * and such requests share one ceiling, 1,000 waiting per tenant, which only they can fill, so run the device login
 * behind `SssbApp`'s distribution.
 */

/** How long a request waits for the person. */
const LIFETIME_MS = 10 * 60 * 1_000
/** How often a CLI may poll, at first, in seconds (RFC 8628's default). */
const INTERVAL_SECONDS = 5
/** Polls of codes that name no request, per IPv4 address or IPv6 /48 per minute in a tenant. */
const MISSES_PER_NETWORK_PER_MINUTE = 120
/** Requests asked for per network (an IPv4 address, an IPv6 /64) per minute in a tenant. */
const STARTS_PER_NETWORK_PER_MINUTE = 30
/** Requests asked for per IPv6 /48 per minute in a tenant: looser, since one site holds many /64s. */
const STARTS_PER_SITE_PER_MINUTE = 120
/** The approval page's lookups and decisions per person per minute, right or wrong. */
const LOOKUPS_PER_PERSON_PER_MINUTE = 20
const MINUTE_MS = 60_000
/** RFC 8628 6.1's user-code alphabet: consonants, so a code spells no word and reads unambiguously. */
const USER_ALPHABET = 'BCDFGHJKLMNPQRSTVWXZ'
const USER_LENGTH = 8
const DEVICE_CODE = /^sssb_dvc_([0-9a-f]{32})_([0-9a-f]{64})$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const VIA = 'device-login'

function sha256(text: string): string {
    return createHash('sha256').update(text, 'utf8').digest('hex')
}

function uuidOf(hex: string): string {
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

/** A user code as typed, normalised (upper case, the separator and spaces dropped), or null when it cannot be one. */
function normalUserCode(value: unknown): string | null {
    if (typeof value !== 'string' || value.length > 32) return null
    const code = value.toUpperCase().replace(/[\s-]/g, '')
    if (code.length !== USER_LENGTH || [...code].some((c) => !USER_ALPHABET.includes(c))) return null
    return code
}

/** The hash a user code is stored under: of the tenant and the code, so one code's hash is no other tenant's. */
function userHashOf(tenantId: string, code: string): string {
    return sha256(`${tenantId}:${code}`)
}

/**
 * An IPv6 address's first `groups` groups, written without leading zeros, or the IPv4 address an IPv4-mapped one maps
 * (`{ v4 }`); null for an address that is not one.
 */
function addressParts(address: string, groups: number): { v4: string } | { v6: string } | null {
    const kind = isIP(address)
    if (kind === 4) return { v4: address }
    if (kind !== 6) return null
    const lower = address.toLowerCase()
    const [head = '', tail = ''] = lower.split('::')
    const left = head === '' ? [] : head.split(':')
    const right = lower.includes('::') ? (tail === '' ? [] : tail.split(':')) : []
    // An IPv4 tail (`::ffff:1.2.3.4`) takes two groups' room.
    const width = right.length > 0 && isIP(right[right.length - 1]!) === 4 ? 1 : 0
    const all = lower.includes('::')
        ? [...left, ...Array<string>(8 - width - left.length - right.length).fill('0'), ...right]
        : left
    const last = all[all.length - 1] ?? ''
    if (isIP(last) === 4) {
        const mapped = all.slice(0, -1)
        if (mapped.length === 6 && mapped.slice(0, 5).every((g) => /^0+$/.test(g)) && mapped[5] === 'ffff') {
            return { v4: last }
        }
    }
    return {
        v6: all
            .slice(0, groups)
            .map((g) => g.replace(/^0+(?=.)/, ''))
            .join(':'),
    }
}

/**
 * The key of the network `address` is in, for the per-network caps: an IPv4 address itself, an IPv6 address's /64 (one
 * visitor holds one at least), hashed; null for an address that is not one (or unknown). An IPv4-mapped IPv6 address is
 * its IPv4 address.
 */
export function deviceNetworkKey(address: string | undefined): string | null {
    const parts = address === undefined ? null : addressParts(address, 4)
    if (parts === null) return null
    return 'v4' in parts ? sha256(`4:${parts.v4}`) : sha256(`6:${parts.v6}`)
}

/**
 * The key of the wider IPv6 network `address` is in, its /48 (a site, which one holder may split into many /64s), for
 * the looser cap on starts; null for an IPv4 address, which has no wider network here, and for an unknown one.
 */
function deviceSiteKey(address: string | undefined): string | null {
    const parts = address === undefined ? null : addressParts(address, 3)
    return parts === null || 'v4' in parts ? null : sha256(`48:${parts.v6}`)
}

/**
 * The key misses are counted under: an IPv4 address, or an IPv6 address's /48. A live CLI misses only once its request
 * has ended, so a site's holders sharing one count costs them nothing, and a holder of a /48 cannot add a row per /64.
 */
function deviceMissKey(address: string | undefined): string | null {
    return deviceSiteKey(address) ?? deviceNetworkKey(address)
}

/** The tenant a request names, or the deployment's own when it names none and there is one. */
async function tenantOf(slug: unknown): Promise<string | null> {
    if (slug !== undefined && slug !== null) {
        if (typeof slug !== 'string' || !SLUG.test(slug)) return null
        return tenantIdForSlug(db, slug)
    }
    const { tenancy } = authSettings()
    if (tenancy.kind === 'single') return tenantIdForSlug(db, tenancy.tenantSlug)
    await db.ready()
    const tenants = await db.getDb().selectFrom('tenants').select('id').limit(2).execute()
    return tenants.length === 1 ? tenants[0]!.id : null
}

/** Why a request or a decision was refused. */
export type DeviceLoginRefusal = 'invalid-request' | 'unknown-tenant' | 'too-many' | 'invalid-label' | 'invalid-expiry'

/** A device login was refused; `code` says why. Nothing was stored. */
export class DeviceLoginRefusedError extends Error {
    readonly code: DeviceLoginRefusal
    constructor(code: DeviceLoginRefusal) {
        super(`device login refused: ${code}`)
        this.name = 'DeviceLoginRefusedError'
        this.code = code
    }
}

/** What a CLI is answered when it asks (RFC 8628 3.2, in SSSB's spelling). */
export interface StartedDeviceLogin {
    deviceCode: string
    /** `XXXX-XXXX`, for the person to type. */
    userCode: string
    /** The page the person opens and types the code into. Never with the code in it. */
    verificationUri: string
    expiresIn: number
    interval: number
}

/**
 * `text` with its trailing slashes removed, by a loop: the regex it replaces (`/\/+$/`) backtracks over a long run of
 * slashes that does not end the string, polynomial time on input an origin could carry.
 */
function withoutTrailingSlashes(text: string): string {
    let end = text.length
    while (end > 0 && text.charCodeAt(end - 1) === 0x2f) end--
    return text.slice(0, end)
}

/**
 * Starts a device login for a CLI that is nobody yet: a request in its tenant, and the codes. `origin` is the app's
 * public origin and `locale` the page's, for the address the person opens; `address` is `clientAddress(request)`.
 *
 * @throws DeviceLoginRefusedError `invalid-label`, `unknown-tenant` (none named and the deployment has several, or a
 *   slug that names none), or `too-many` (the network's or the IPv6 site's starts a minute, or too many waiting).
 */
export async function startDeviceLogin(input: {
    tenant: unknown
    label: unknown
    address: string | undefined
    origin: string
    locale: string
}): Promise<StartedDeviceLogin> {
    const label = personalTokenLabel(input.label)
    if (label === null) throw new DeviceLoginRefusedError('invalid-label')
    const tenantId = await tenantOf(input.tenant)
    if (tenantId === null) throw new DeviceLoginRefusedError('unknown-tenant')
    // The /48 is read first, and a start it is full for writes nothing, so one holder rotating the /64s of a /48 adds at
    // most about `STARTS_PER_SITE_PER_MINUTE` network rows a minute, not one per request. It counts only the starts the
    // network let through, so one /64 uses at most its own 30 of it and never locks its neighbours out.
    const networkKey = deviceNetworkKey(input.address)
    const siteKey = deviceSiteKey(input.address)
    const within = await hitDeviceLoginRateWithin(
        db,
        tenantId,
        networkKey === null ? null : `start:${networkKey}`,
        STARTS_PER_NETWORK_PER_MINUTE,
        siteKey === null ? null : { bucket: `start:${siteKey}`, max: STARTS_PER_SITE_PER_MINUTE },
        MINUTE_MS,
    )
    if (!within) throw new DeviceLoginRefusedError('too-many')
    // A clash of codes (a user code another waiting request holds) makes new ones; three in a row is no clash.
    for (let attempt = 0; attempt < 3; attempt++) {
        const deviceCode = `sssb_dvc_${tenantId.replaceAll('-', '')}_${randomBytes(32).toString('hex')}`
        const user = Array.from({ length: USER_LENGTH }, () => USER_ALPHABET[randomInt(USER_ALPHABET.length)]).join('')
        const stored = await insertDeviceLogin(db, {
            tenantId,
            deviceHash: sha256(deviceCode),
            userHash: userHashOf(tenantId, user),
            label,
            networkKey,
            intervalSeconds: INTERVAL_SECONDS,
            lifetimeMs: LIFETIME_MS,
        })
        if (stored === 'too-many') throw new DeviceLoginRefusedError('too-many')
        if (stored === 'stored') {
            return {
                deviceCode,
                userCode: `${user.slice(0, 4)}-${user.slice(4)}`,
                verificationUri: `${withoutTrailingSlashes(input.origin)}/${input.locale}/device`,
                expiresIn: LIFETIME_MS / 1_000,
                interval: INTERVAL_SECONDS,
            }
        }
    }
    throw new Error('startDeviceLogin: three user codes in a row clashed')
}

/** The person, and their session's tenant and team, deciding on the page. */
export interface DeviceLoginPerson {
    tenantId: string
    orgId: string
    userId: string
}

/** Counts one of the person's lookups or decisions; false past the cap. */
function personWithinCap(person: DeviceLoginPerson): Promise<boolean> {
    return hitDeviceLoginRate(
        db,
        person.tenantId,
        `lookup:${sha256(person.userId)}`,
        MINUTE_MS,
        LOOKUPS_PER_PERSON_PER_MINUTE,
    )
}

/**
 * The waiting request the person's typed `userCode` names in their tenant, for the page to show before they decide:
 * what the CLI calls itself and when it asked. Null for a code that names none (malformed, unknown, another tenant's,
 * expired, decided). Call it only after the route's `authorize`, as `deviceLoginLookupPOST` does.
 *
 * @throws DeviceLoginRefusedError `too-many`: the person's lookups and decisions passed 20 a minute.
 */
export async function lookUpDeviceLogin(
    person: DeviceLoginPerson,
    userCode: unknown,
): Promise<{ label: string; requestedAt: string } | null> {
    if (!(await personWithinCap(person))) throw new DeviceLoginRefusedError('too-many')
    const code = normalUserCode(userCode)
    if (code === null) return null
    const waiting = await findWaitingDeviceLogin(db, person.tenantId, userHashOf(person.tenantId, code))
    return waiting && { label: waiting.label, requestedAt: waiting.createdAt }
}

/**
 * The person's decision on the waiting request their typed `userCode` names: approved (the token to come is theirs, in
 * their session's team, with `label` and `expiresInDays`), or denied. True when it was decided; false for a code that
 * names no waiting request. Records `device-login.approved` or `device-login.denied`.
 *
 * Call it ONLY on the path of the person's own session request, after
 * `authorize(user, orgId, 'create', { type: 'PersonalToken', ownerId: user.id, orgId })` and, for an approval, the
 * step-up, as `deviceLoginDecidePOST` does: an approved request becomes a token that acts as that person.
 *
 * @throws DeviceLoginRefusedError `too-many`, `invalid-label` or `invalid-expiry` (approving only).
 */
export async function decideDeviceLogin(
    person: DeviceLoginPerson,
    input: {
        userCode: unknown
        approve: boolean
        label?: unknown
        expiresInDays?: unknown
        /**
         * Whether the approving session had passed a second factor of a person who has one set up
         * (`sessionPassedOwnSecondFactor(user)`, `@sssb/kit/core/second-factor`): the token the poll issues carries it,
         * and one without it is revoked once the deployment requires a second factor of its person. Absent: `false`.
         */
        secondFactor?: boolean
    },
): Promise<boolean> {
    if (
        !UUID.test(person.tenantId) ||
        !UUID.test(person.orgId) ||
        person.userId === '' ||
        person.userId.includes(':')
    ) {
        throw new Error('decideDeviceLogin: a person, their tenant and their team, as the session gives them')
    }
    if (!(await personWithinCap(person))) throw new DeviceLoginRefusedError('too-many')
    const code = normalUserCode(input.userCode)
    if (code === null) return false
    const hash = userHashOf(person.tenantId, code)
    if (!input.approve) {
        return decideRow(db, person.tenantId, hash, { approve: false, orgId: person.orgId, userId: person.userId })
    }
    const label = personalTokenLabel(input.label)
    if (label === null) throw new DeviceLoginRefusedError('invalid-label')
    const days = input.expiresInDays
    if (
        days !== null &&
        (typeof days !== 'number' || !Number.isInteger(days) || days < 1 || days > PERSONAL_TOKEN_MAX_DAYS)
    ) {
        throw new DeviceLoginRefusedError('invalid-expiry')
    }
    return decideRow(db, person.tenantId, hash, {
        approve: true,
        orgId: person.orgId,
        userId: person.userId,
        tokenLabel: label,
        expiresInDays: days,
        secondFactor: input.secondFactor === true,
    })
}

/**
 * A poll whose device code names no request: counted against the network's misses (only misses: a live request's
 * polls are held by its own interval, so a neighbour on the same network cannot use up a real CLI's polls), and
 * `slow_down` past 120 a minute, else `invalid_grant`. A code naming a tenant that does not exist is counted nowhere.
 * The network is an IPv4 address or an IPv6 /48 (`deviceMissKey`), never a /64, so rotating /64s adds no rows.
 */
async function missed(tenantId: string, network: string | null): Promise<DevicePollAnswer> {
    if (network === null) return { error: 'invalid_grant' }
    await db.ready()
    const tenant = await db.getDb().selectFrom('tenants').select('id').where('id', '=', tenantId).executeTakeFirst()
    if (!tenant) return { error: 'invalid_grant' }
    const within = await hitDeviceLoginRate(db, tenantId, `poll:${network}`, MINUTE_MS, MISSES_PER_NETWORK_PER_MINUTE)
    return { error: within ? 'invalid_grant' : 'slow_down' }
}

/** A poll's answer: the token, or RFC 8628's error for the CLI. */
export type DevicePollAnswer =
    | { issued: IssuedPersonalToken }
    | { error: 'authorization_pending' | 'slow_down' | 'expired_token' | 'access_denied' | 'invalid_grant' }

/**
 * One poll by a CLI that is nobody yet, with its device code (RFC 8628 3.4, 3.5): the token once the person has
 * approved (`issuePersonalToken`'s rules, with the approval's person, team, label and life, `via: 'device-login'`, claimed in the token's own transaction, while the
 * person is still a member of that team), else `authorization_pending`, `slow_down` (polled within its interval, or, for a code
 * that names no request, the network's misses past 120 a minute), `expired_token`, `access_denied`, or `invalid_grant` (no such request: a code
 * that is malformed, another tenant's, already collected, or cancelled by `revokePersonalTokensIn`). Possession of the device code is what authorizes it: a
 * route that calls it is the device login's token route, exempt from `authorize(...)` by SSSB's exemption for
 * `cli-login/device/token/route.ts`, whose gate is a call to this function.
 *
 * @throws PersonalTokenRefusedError `too-many`, `erasing` or `late`, from issuing the token (the approval is spent).
 */
export async function pollDeviceLogin(input: {
    deviceCode: unknown
    address: string | undefined
}): Promise<DevicePollAnswer> {
    const match = typeof input.deviceCode === 'string' ? DEVICE_CODE.exec(input.deviceCode) : null
    if (!match) return { error: 'invalid_grant' }
    const tenantId = uuidOf(match[1]!)
    const polled = await pollDeviceLoginRow(db, tenantId, sha256(input.deviceCode as string))
    switch (polled.state) {
        case 'unknown':
            return missed(tenantId, deviceMissKey(input.address))
        case 'expired':
            return { error: 'expired_token' }
        case 'denied':
            return { error: 'access_denied' }
        case 'slow-down':
            return { error: 'slow_down' }
        case 'pending':
            return { error: 'authorization_pending' }
        case 'approved': {
            // Still a member of the team now: an approval made just before the person was removed mints nothing after it.
            const org = await orgIdentityForId(db, tenantId, polled.orgId)
            const member = org ? await auth.getMember(org.slug, polled.userId, { tenantId }) : null
            // Claimed only now, so a failure above leaves the approval for the next poll; a refusal spends it.
            if (!member) {
                if (!(await claimDeviceLogin(db, tenantId, polled.id))) return { error: 'invalid_grant' }
                return { error: 'access_denied' }
            }
            // Claimed in the token's own transaction, under the person's lock, so `revokePersonalTokensIn` either
            // cancels the approval first or revokes the token after (safeinsights/sssb#1124).
            const issued = await issueToken(
                {
                    tenantId,
                    orgId: polled.orgId,
                    userId: polled.userId,
                    label: polled.tokenLabel,
                    expiresAt:
                        polled.expiresInDays === null
                            ? null
                            : new Date(currentInstant().getTime() + polled.expiresInDays * 86_400_000),
                    credential: { kind: 'session', id: null },
                    secondFactor: polled.secondFactor,
                    via: VIA,
                },
                (trx) => claimDeviceLoginIn(trx, tenantId, polled.id),
            )
            // Another poll took it, or a revocation cancelled it.
            if (issued === null) return { error: 'invalid_grant' }
            return { issued }
        }
    }
}
