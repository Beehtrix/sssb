import type { AnalyticsPort } from '@sssb/kit/ports/analytics'
import type { AuthPort } from '@sssb/kit/ports/auth'
import type { LlmPort } from '@sssb/kit/ports/llm'
import type { StoragePort } from '@sssb/kit/ports/storage'
import { refuseCrossSite } from '@sssb/kit/server-lib/cross-site'
import type { PersonCredentialVerifier } from '@sssb/kit/server-lib/person-caller'
import type { ServiceCallerOptions, ServiceIdentity } from '@sssb/kit/service-auth/verify'

/**
 * STAND-INS for the fixture routes in this tree, which are scanned and never served (see ./dockets/route.ts).
 *
 * The authorization scan counts an exemption's gate only when its name is IMPORTED into the route, under the name
 * it is exported by (@sssb/kit/authz/route-scan.ts): a local `const isSimulated = true` or `const withWebhookSecret =
 * (h) => h` is a look-alike, not the gate, and a handler that relies on one fails its exemption. So the fixture's
 * routes import their stand-ins from here, as an app's routes import the real ones.
 *
 * Why stand-ins at all: the real ones cannot be imported into this tree. `isSimulated`, `auth`, `llm` and
 * `analytics` come from @sssb/kit/adapters, which pulls the whole adapter registry and `server-only`;
 * `acceptInvite` is the fake auth adapter's own entry point; and the wrappers are app-side machinery, each
 * app composing them over its own respond helpers. `auth`, `llm` and `analytics` are typed against the
 * ports they stand for, so a port rename breaks the build here instead of leaving an exemption's gate pointed at a
 * call that no longer exists.
 */

/** Annotated `boolean` so `if (!isSimulated)` is not narrowed away. */
export const isSimulated: boolean = true

export const auth: Pick<AuthPort, 'requireUser' | 'updateProfile' | 'setActiveOrg' | 'signOut'> = {
    requireUser: async () => {
        throw new Error('fixture route — never served')
    },
    updateProfile: async () => {
        throw new Error('fixture route — never served')
    },
    setActiveOrg: async () => {},
    signOut: async () => {},
}

export const llm: Pick<LlmPort, 'complete'> = { complete: async () => ({ text: '' }) }

export const analytics: Pick<AnalyticsPort, 'capture'> = { capture: async () => {} }

export const storage: Pick<StoragePort, 'get'> = { get: async () => null }

/**
 * A read of org-scoped rows, as an app's domain module offers one (the fixture's dockets, by org). The fixture's
 * authorized read (./dockets/route.ts) calls it so that it READS something: a read handler that reads nothing passes
 * the scan without `authorize(...)`, which would make that read prove nothing.
 */
export const listDockets = async (orgId: string): Promise<Array<{ id: string; orgId: string }>> => [
    { id: 'docket-1', orgId },
]

/** The simulated world's state, as a Simulator route reads it. */
export const readSimulatedWorld = async (): Promise<{ orgs: string[] }> => ({ orgs: ['depot', 'annex'] })

/**
 * Not typed against a port, because it is not on one: redeeming an invite token is the fake auth adapter's
 * own entry point (@sssb/kit/adapters/fake/auth), which real mode replaces with the provider's hosted ticket flow.
 */
export const acceptInvite = async (inviteId: string): Promise<{ id: string }> => ({ id: inviteId })

/**
 * The fixture's person-credential verifier: a `fixture-badge` (the fixture's `AppPersonCredentialKind`) in the
 * `x-fixture-badge` header, as an app's verifier sits in a module of its own and is imported by name (the scan refuses
 * one written in the route). It verifies no badge: an app's looks the token up by its hash, in constant time, and
 * returns the person, tenant and org the row binds it to.
 */
export const badgeTokens: PersonCredentialVerifier = { header: 'x-fixture-badge', verify: async () => null }

/** Returns the handler Next would call, as the apps' wrapper does. */
export const withWebhookSecret =
    (handler: () => Promise<Response>): ((request: Request) => Promise<Response>) =>
    () =>
        handler()

/** Verifies nothing; hands the handler an empty verified message, as the real wrapper hands it the one it verified. */
export const withStandardWebhookSignature: (
    handler: (ctx: { webhook: { id: string; timestamp: number; body: string } }) => Promise<Response>,
    options: { secretEnv: string },
) => (request: Request) => Promise<Response> = (handler) => () =>
    handler({ webhook: { id: 'fixture-message', timestamp: 0, body: '' } })

const IDENTITY: ServiceIdentity = {
    kind: 'org-service',
    keyId: 'wharf-key',
    tenantId: 'harbor',
    tenantSlug: 'harbor',
    orgId: 'wharf',
    orgSlug: 'wharf',
}

/**
 * Verifies nothing; hands the handler the identity a verified service key would carry, as `ctx.identity`. Takes the
 * options the real wrapper hands `verifyServiceCaller`, so a route can be scanned with them.
 */
export const withServiceCaller: (
    handler: (ctx: { identity: ServiceIdentity }) => Promise<Response>,
    options?: ServiceCallerOptions,
) => (request: Request) => Promise<Response> = (handler) => () => handler({ identity: IDENTITY })

/**
 * The app's error-mapping wrapper, reduced to what the scan reads in it: the cross-site guard first, its refusal
 * returned, as the apps' `withPortErrors(request, fn)` in their `src/app/api/respond.ts` does. The scan follows a
 * mutation's `return withPortErrors(request, …)` here, to this declaration, and finds it opening with the guard's idiom
 * (`@sssb/kit/authz/route-policy`, `MUTATION_GUARD`). The guard itself is the real one: it is a pure function of the
 * request.
 */
export async function withPortErrors(request: Request, fn: () => Promise<Response>): Promise<Response> {
    const refused = refuseCrossSite(request)
    if (refused) return refused
    return fn()
}
