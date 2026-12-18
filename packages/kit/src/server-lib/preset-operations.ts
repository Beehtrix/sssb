import { organizations, people } from '@sssb/app-config/seed'
import { auth, db } from '../adapters/index'
import { KNOWN_FLAGS, setFlag } from '../adapters/fake/analytics'
import { setActorHold } from '../adapters/fake/simulator'
import { DEMO_INBOUND_DOMAIN, formatInboundRecipient, simulatedSenderVerdict } from '../core/inbound-email'
import type { ActorHoldArgs, FlagArgs, FrameworkPresetOperation, InboundArgs, InviteArgs } from '../core/presets'
import { orgIdForSlug } from '../db/org-lookup'
import { tenantIdForSlug } from '../db/tenant-lookup'
import { intakeInboundEmail } from '../inbound-email/intake'
import { ForbiddenError, NotFoundError } from '../ports/errors'
import { sendOrgInvite } from './invite'

/**
 * The SERVER halves of SSSB's own demo-preset operation kinds (@sssb/kit/core/presets.ts) — what `invite`,
 * `inbound`, `flag` and `actor.hold` DO when the server replays a preset, through the same server code the product
 * runs: `sendOrgInvite` for an invite, the framework intake (and the app's registered handler) for an
 * inbound email, the fake analytics store for a flag, the Simulator's per-actor hold file for `actor.hold`.
 * @sssb/kit/server-lib/demo-presets.ts composes these with
 * the app's halves (`@sssb/app-config/preset-operations`) and dispatches each step to one.
 *
 * Published because an app's own server halves are written against this module: the handler and context
 * types, `resolvePresetOrg` (a preset names a team by slug; the server works in uuids), and these halves
 * themselves, so an app that REPLACES an SSSB kind can wrap SSSB's half rather than copy it. It never
 * imports the seam's `@sssb/app-config/preset-operations`, so an app half importing it closes no cycle.
 *
 * An operation the world cannot perform (a person, team or flag the seed does not have) THROWS rather
 * than being skipped: SSSB's seam-conformance suite already held every registered preset to these rules
 * (`presetProblems`), so reaching one means that gate was bypassed.
 */

/** The named results bound so far in this replay (`as` → the id of what that step created). */
export interface PresetRefs {
    /** The id bound to `name`; throws when no earlier step bound it. */
    resolve(name: string): string
}

export interface ServerPresetOperationContext {
    /** The request URL the replay was asked for on — where links in emails it sends must point. */
    baseUrl: string
    refs: PresetRefs
}

/**
 * One kind's server half. Returns `{ ref }` — the id of the row it created — when it created one, so a
 * step with `as` can name it; nothing when it did not. Gets its ports from @sssb/kit/adapters/index itself,
 * as server code does.
 *
 * Written as a method type on purpose: method parameters are compared bivariantly, so a half typed for
 * its own kind's arguments fits the `Record<string, ServerPresetOperationHandler>` registry.
 */
export type ServerPresetOperationHandler<Args = unknown> = {
    method(args: Args, ctx: ServerPresetOperationContext): Promise<{ ref?: string | undefined } | void>
}['method']

/** A preset names a team by slug (seed vocabulary); the server's writes need its tenant and org uuids. */
export async function resolvePresetOrg(
    orgSlug: string,
): Promise<{ tenantId: string; orgId: string; orgName: string; tenantSlug: string }> {
    const org = organizations.find((candidate) => candidate.slug === orgSlug)
    const tenantId = org ? await tenantIdForSlug(db, org.tenantSlug) : null
    const orgId = org && tenantId ? await orgIdForSlug(db, tenantId, orgSlug) : null
    if (!org || !tenantId || !orgId) throw new NotFoundError(`unknown org: ${orgSlug}`)
    return { tenantId, orgId, orgName: org.name, tenantSlug: org.tenantSlug }
}

const invite: ServerPresetOperationHandler<InviteArgs> = async (args, ctx) => {
    const inviter = people.find((person) => person.id === args.by)
    const { tenantId, orgId, orgName, tenantSlug } = await resolvePresetOrg(args.org)
    if (!inviter) throw new NotFoundError(`unknown person: ${args.by}`)
    // The org route's 409, kept here too: the build-time gate already refuses a duplicate, and refusing it
    // again at replay keeps a bypassed gate from minting a second membership — the static twin refuses it
    // as well (`inviteInto` answers false).
    const members = await auth.listMembers(args.org, { tenantId })
    if (members.some((member) => member.email.toLowerCase() === args.email.toLowerCase())) {
        throw new ForbiddenError(`already a member or invited: ${args.email}`)
    }
    await sendOrgInvite({
        inviter,
        tenantSlug,
        tenantId,
        orgId,
        orgSlug: args.org,
        orgName,
        email: args.email,
        role: args.role,
        members,
        baseUrl: ctx.baseUrl,
    })
}

const inbound: ServerPresetOperationHandler<InboundArgs> = async (args) => {
    // The seed names each team's tenant, and the address carries it, as every address the world hands out does. A team
    // the seed does not hold gets the single-tenant shape, which intake files nowhere in a world of two tenants.
    const tenantSlug = organizations.find((candidate) => candidate.slug === args.org)?.tenantSlug ?? null
    const outcome = await intakeInboundEmail(db, auth, {
        to: formatInboundRecipient({
            tenantSlug,
            orgSlug: args.org,
            handler: args.handler,
            domain: DEMO_INBOUND_DOMAIN,
        }),
        from: args.from,
        senderVerdict: simulatedSenderVerdict(args.from),
        subject: args.subject,
        bodyText: args.body,
    })
    // The row the app's handler opened, if it opened one — a declined email names nothing.
    return { ref: outcome.subjectId ?? undefined }
}

const flag: ServerPresetOperationHandler<FlagArgs> = async (args) => {
    if (!KNOWN_FLAGS.includes(args.flag)) throw new NotFoundError(`unknown flag: ${args.flag}`)
    setFlag(args.flag, args.enabled)
}

// An actor id the registry lacks is not checked here (the framework does not value-import the app's actor
// list, ADR-0012): it would write a hold nothing reads, and the seam-conformance gate (`presetProblems`)
// rejects the preset that names it.
const actorHold: ServerPresetOperationHandler<ActorHoldArgs> = async (args) => {
    setActorHold(args.actor, args.held)
}

/** SSSB's server halves, by kind — one for every framework kind (`satisfies` makes that exhaustive). An
 *  app entry of the same kind replaces one (@sssb/kit/server-lib/demo-presets.ts). */
export const frameworkPresetOperationHandlers = {
    invite,
    inbound,
    flag,
    'actor.hold': actorHold,
} satisfies Record<FrameworkPresetOperation['op'], ServerPresetOperationHandler>
