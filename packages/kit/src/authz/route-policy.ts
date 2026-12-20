import type { Exemption, Gate, KitCallee, MutationGuard, ScanPolicy } from './route-scan'

/**
 * THE FRAMEWORK'S AUTHORIZATION POLICY: the exemptions and gates the authorization scan applies to every route
 * tree it walks. Every exported route handler, a read (GET/HEAD/OPTIONS) as well as a mutation
 * (POST/PUT/PATCH/DELETE), must reach `authorize(...)` on its own path (./route-scan.ts judges that), or its route must
 * sit in the justified exemption map below AND the handler must pass that exemption's gate. A read handler may also
 * pass by reading nothing (./route-scan.ts `readsNothing`: naming nothing from outside itself but inert globals,
 * primitive consts, a few named imports and its request), which needs no entry here. An entry applies to every verb of the routes it names, each judged against its gate on its own.
 *
 * It lives in source, not in a test, because two scans apply it: the kit's own (`authorized-mutations.test.ts`, over
 * the framework's reference tree `packages/kit/test-fixture/api`, which is also what keeps every entry here from
 * going stale) and the conformance suite's `authz-mutations` check (`@sssb/kit/testing`), over each app's own
 * `src/app`. An app cannot edit this map; it names exemptions of its own in `<app>/authz-exemptions.mjs`
 * (./app-exemptions.ts), which may not collide with an entry here.
 *
 * Exemption keys are paths relative to a root's `exemptDir` (an app's `src/app/api`, or the fixture's `api/`), each
 * with the reason it needs no per-actor authorize(...) call. Blanket by prefix (whole dirs) or exact by file. Keep
 * this list honest: a new route that isn't genuinely one of these must call authorize(...), not be added
 * here. Every entry is backed by a file in the fixture tree, which is what keeps the staleness checks meaningful.
 *
 * EVERY exemption names the gate its reason rests on as `mustMatch`, and the scan checks it on EVERY exempted
 * HANDLER, per verb, so the claim is ENFORCED, not prose: a guarded POST does not carry an open DELETE
 * beside it. `mustMatch` is REQUIRED (`isGate` below, which the kit's test applies to every entry) because a bare
 * exemption is matched by RELATIVE PATH IN EVERY ROOT, including an adopter's app. Without a gate,
 * `profile/route.ts` would exempt any file at that path from authorize(...): an adopter's PUT that updated any user
 * by id would ship un-authorized and the gate would stay green. With one, that handler has to reach
 * `auth.updateProfile(` — a port call that takes no user id and so cannot express "update someone else" — to inherit
 * the exemption.
 *
 * A framework gate is one of three kinds (./route-scan.ts, `Gate`; a fourth, `reads-only`, is for an app's entries), and the kind is the entry's statement of what "guarded"
 * means for its reason:
 *
 * - `wrapped-by`: the guard WRAPS the handler, so the handler must BE the call (`export const POST =
 *   withWebhookSecret(…)`). Reaching the guard somewhere inside is not enough.
 * - `calls`: the reason rests on a port call the handler makes, so the handler must reach that call. Every framework
 *   callee is pinned to the kit (`KitCallee`: the kit's file the import lands on, and the name it exports there), as
 *   `authorize` and `withServiceCaller` are known by their file (safeinsights/sssb#1001, #1013): matched by name, an
 *   app's route at `cli-login/token/route.ts` calling a `redeemCliLoginCode` of its own would be exempt from
 *   authorize(...). The fixture route behind each entry (`packages/kit/test-fixture/api`) reaches the kit's own.
 * - `opens-with-simulated-404`: the handler's FIRST statement is `if (!isSimulated) return …`.
 *
 * What a gate does NOT promise: it proves the exempted route is the KIND of route the reason describes, not that
 * the reason's full claim holds. `analytics.capture(` proves a handler is the telemetry beacon; it cannot prove the
 * route reads nothing else. The gates are strongest where the reason is mechanical (a simulated-mode 404, a signature
 * wrapper, a self-only port call) and weakest where it is about intent. See ADR-0012 for the trade-off in full.
 */
const SIMULATED_404: Gate = { kind: 'opens-with-simulated-404' }
const WEBHOOK_WRAPPERS: Gate = {
    kind: 'wrapped-by',
    callees: ['withWebhookSecret', 'withMailgunSignature', 'withStandardWebhookSignature'],
}
const SERVICE_CALLER: Gate = { kind: 'wrapped-by', callees: ['withServiceCaller'] }

/** SSSB's ports, as an app imports them (`@sssb/kit/adapters/index`): `auth` and `analytics`. */
const ADAPTERS = 'src/adapters/index.ts'
/** A call to the member `member` of the port `port`, exported by the kit's adapter registry (ADAPTERS). */
const portCall = (port: string, member: string): Gate => ({
    kind: 'calls',
    callees: [
        {
            kitFile: ADAPTERS,
            name: port,
            member,
            reach: `import \`${port}\` from @sssb/kit/adapters/index itself, not through a module of the app's own`,
        } satisfies KitCallee,
    ],
})

// No `service/` entry, deliberately. A service caller used to be exempt here as "org-scoped by
// construction"; it is now a MACHINE actor (@sssb/kit/core/abilities `MachineActor`) and its mutations call
// authorize(...) like any other route, so the per-action check replaced the blanket one (ADR-0012
// addendum, 2026-11-16). The fixture's service/jobs/route.ts is that machine route. What the old entry
// ALSO guaranteed (that a service route verifies its caller) is kept, below.
export const EXEMPT_PREFIXES: Readonly<Record<string, Exemption>> = {
    'webhooks/': {
        reason:
            'authenticated by a machine caller, not a user session — a shared webhook secret ' +
            '(withWebhookSecret), the Mailgun inbound signature (withMailgunSignature) or a Standard Webhooks ' +
            'signature (withStandardWebhookSignature) — so no per-actor ability applies',
        mustMatch: WEBHOOK_WRAPPERS,
    },
    'simulator/': {
        reason: 'simulated-world surface, simulated-mode-gated (404 in real) — never a product mutation path',
        mustMatch: SIMULATED_404,
    },
}

export const EXEMPT_FILES: Readonly<Record<string, Exemption>> = {
    'profile/route.ts': {
        reason: 'self-service: the subject is the caller (User.update is self-only), no cross-actor authorization',
        // The port call that MAKES it self-only: updateProfile takes no user id, so a route that
        // updates another user by id cannot be written through it and cannot inherit this exemption.
        mustMatch: portCall('auth', 'updateProfile'),
    },
    // No `assistant/route.ts` entry, deliberately (safeinsights/sssb#362). It exempted a route that calls the LLM
    // port as "stateless", but a model-calling route that reads the org's rows (as its tools, or as its prompt) is an
    // org-scoped read like any other: a person placed in the org with no standing (the role `none`) would read them
    // through it. Its gate, an `llm.*` call, could not tell such a route from one that reads nothing. The fixture's
    // assistant/route.ts now authorizes, as the showcase's does.
    'analytics/page-view/route.ts': {
        reason: 'telemetry beacon — records a page view, mutates no product resource',
        mustMatch: portCall('analytics', 'capture'),
    },
    'auth/org/route.ts': {
        reason: 'setActiveOrg enforces membership at the auth port (ForbiddenError for non-members)',
        mustMatch: portCall('auth', 'setActiveOrg'),
    },
    'auth/signout/route.ts': {
        reason: 'session lifecycle (sign-out) — no product resource, runs post-authz',
        mustMatch: portCall('auth', 'signOut'),
    },
    'auth/dev-signin/route.ts': {
        reason: 'session lifecycle (dev sign-in) — pre-authz by definition, simulated-mode only',
        mustMatch: SIMULATED_404,
    },
    'auth/accept-invite/route.ts': {
        reason: 'invite acceptance is authorized by possession of the invite token, before any membership exists',
        // The simulated identity provider's acceptance (`@sssb/kit/adapters/fake/auth`, published), which the kit's
        // `acceptInvitePOST` calls: the apps and the fixture re-export that handler.
        mustMatch: {
            kind: 'calls',
            callees: [
                {
                    kitFile: 'src/adapters/fake/auth.ts',
                    name: 'acceptInvite',
                    reach:
                        'export { acceptInvitePOST as POST } from @sssb/kit/server-lib/simulated-session-handlers, ' +
                        'or import `acceptInvite` from @sssb/kit/adapters/fake/auth',
                },
            ],
        },
    },
    'cli-login/token/route.ts': {
        reason:
            "a command-line login's trade (safeinsights/sssb#108): a CLI that is nobody yet turns the one-time code a " +
            'person approved from their own session, and its PKCE verifier, into a personal API token for that person; ' +
            'possession of the code and verifier authorizes it, as an invitation id authorizes its acceptance, and the ' +
            'approval is where authorize(...) and the step-up ran',
        // The kit's redeeming function, in a module the kit does not publish (safeinsights/sssb#1013): only the kit's
        // own `cliLoginTokenPOST`, which imports it relatively, reaches it, so the route re-exports that handler.
        mustMatch: {
            kind: 'calls',
            callees: [
                {
                    kitFile: 'src/server-lib/cli-login.ts',
                    name: 'redeemCliLoginCode',
                    reach: 'export { cliLoginTokenPOST as POST } from @sssb/kit/server-lib/cli-login-handlers',
                },
            ],
        },
    },
    'cli-login/device/route.ts': {
        reason:
            "a device login's request (safeinsights/sssb#108, RFC 8628): a CLI that is nobody yet asks for a device code " +
            'and a user code, which grant nothing until a person types the user code in from their own session and ' +
            'approves, where authorize(...) and the step-up run; capped per network',
        // Pinned as the trade's is: the module is not published, so the route re-exports the kit's handler.
        mustMatch: {
            kind: 'calls',
            callees: [
                {
                    kitFile: 'src/server-lib/device-login.ts',
                    name: 'startDeviceLogin',
                    reach: 'export { startDeviceLoginPOST as POST } from @sssb/kit/server-lib/device-login-handlers',
                },
            ],
        },
    },
    'cli-login/device/token/route.ts': {
        reason:
            "a device login's poll (safeinsights/sssb#108, RFC 8628): a CLI that is nobody yet collects the token a " +
            'person approved from their own session; possession of the device code authorizes it, as a command-line ' +
            "login's code and verifier do",
        mustMatch: {
            kind: 'calls',
            callees: [
                {
                    kitFile: 'src/server-lib/device-login.ts',
                    name: 'pollDeviceLogin',
                    reach: 'export { deviceLoginTokenPOST as POST } from @sssb/kit/server-lib/device-login-handlers',
                },
            ],
        },
    },
    'storage-upload/route.ts': {
        reason:
            'simulated-mode-only (404 in real) upload endpoint — the local twin of an S3 presigned POST (multipart) and of a presigned PUT, ' +
            'authenticated by the server-signed HMAC upload-target fields (like the webhook secret), NOT a user ' +
            'session; the upload TARGET was already authorized by the app route that minted it',
        mustMatch: SIMULATED_404,
    },
    'storage/[...key]/route.ts': {
        reason:
            'simulated-mode-only (404 in real) download endpoint — the local twin of an S3 signed GET URL, serving the ' +
            'fake storage adapter by key, to a link whose HMAC and expiry `getSignedDownloadUrl` signed and the route ' +
            'checks (no session); in real mode an object is read through a signed URL that an authorized app route minted',
        // Pinned as the command-line login's trade is (safeinsights/sssb#1069): the opening 404 alone let an app's copy
        // that skipped the link check pass, so the gate is the kit's serving function, which 404s outside simulated
        // mode and checks the link before it reads; its module is not published, so the route re-exports the handler.
        mustMatch: {
            kind: 'calls',
            callees: [
                {
                    kitFile: 'src/server-lib/simulated-download.ts',
                    name: 'serveSimulatedDownload',
                    reach: 'export { simulatedDownloadGET as GET } from @sssb/kit/server-lib/simulated-storage-handlers',
                },
            ],
        },
    },
}

/**
 * Gates a handler under a prefix, read or mutation, must pass IN ADDITION to reaching authorize(...). A route's read
 * handler that reads nothing (./route-scan.ts `readsNothing`) passes without one: it reads no data, so it has no actor
 * to authorize, and the wrapper that builds the actor adds nothing (an inline-headers CORS preflight). A page under the
 * prefix still needs it (`judgePage` asks for the gate first). Authorizing an
 * actor means something only if the actor came from a verified credential: `authorize(` alone is satisfied
 * just as well by a `{ kind: 'machine', credential: { kind: 'service-key' } … }` literal built from the
 * request. So a service handler must also BE the wrapper call that verifies its caller and BUILDS that
 * actor. Matched by relative path in every root, like the exemptions, and backed by a fixture route.
 */
export const REQUIRED_ALONGSIDE: Readonly<Record<string, Exemption>> = {
    'service/': {
        reason:
            "a service route verifies its caller with SSSB's withServiceCaller (@sssb/kit/server-lib/service-caller, " +
            'known by the file it resolves to, never by its name), which builds the machine actor ' +
            '(ctx.actor) the route should authorize. The gate proves the wrapper is the handler, not that the ' +
            'actor authorized is the one it built (a gate proves the KIND of route, not the whole claim)',
        mustMatch: SERVICE_CALLER,
    },
}

/**
 * What the failure says to a route whose caller is not a session, because that is where an author is
 * most likely to look for an exemption, and since 2026-11-16 there is none to find: `service/` routes
 * used to be exempt, and an adopter's old one fails here on taking the update.
 */
const NON_SESSION_HINT =
    'A caller that is not a session authorizes its actor with the three-argument form, ' +
    'authorize(actor, action, subject): a service key via abilityActorFromService (withServiceCaller passes it as ' +
    'ctx.actor), a machine the app verifies via machineActor, or a person holding a non-session credential (a ' +
    "personal API token in a header of the app's own) via requirePersonCaller(request, verifier) from " +
    '@sssb/kit/server-lib/person-caller, which resolves the session instead when the request carries no token. The ' +
    "`service/` exemption was retired on 2026-11-16 (SSSB's guide, topic `callers-and-tokens`)."

/**
 * THE CROSS-SITE GUARD every mutating route handler (POST, PUT, PATCH, DELETE) opens with
 * (`@sssb/kit/server-lib/cross-site`'s `refuseCrossSite`, which the app's `withPortErrors(request, …)` calls first;
 * the shape is `HandlerFacts.reachesCrossSiteGuard`'s, ./route-scan.ts), checked before and apart from authorization: a
 * route exempt from `authorize(...)` because it acts on the session's own person (`auth/org/route.ts`,
 * `profile/route.ts`, `auth/signout/route.ts`) is exactly what a page on a sibling subdomain would make a browser send.
 * Not a page or a Server Action: Next aborts a Server Action whose `Origin` names a host other than the request's
 * (`x-forwarded-host` or `Host`) unless `serverActions.allowedOrigins` lists it, and lets one with no `Origin` through
 * with a warning (next/dist/server/app-render/action-handler.js); a browser sends `Origin` on a cross-origin POST.
 *
 * A route whose caller is a machine, which sends no session cookie, does not take it, and is exempt only while it
 * passes the gate that makes it a machine's: the `webhooks/` wrappers verify a signature or a shared secret (and
 * Mailgun posts a form, which the guard would refuse), `service/`'s wrapper verifies a service caller's token. The
 * simulated-mode files open with the 404 that makes them nothing in a real build: the Simulator's catch-all, whose
 * handler (`@sssb/kit/server-lib/simulator-api`, loaded by `import()` after that line, where the scan cannot follow it)
 * runs the guard itself, and the simulated upload endpoint takes a multipart form or a file's bytes, authenticated by the
 * HMAC fields of the target an authorized route minted. Every entry is backed by a fixture route that passes its gate
 * without the guard, as the exemptions above are.
 *
 * An app cannot add an entry here. Its own simulated-only route that must take a form (a stand-in for something a
 * browser posts one to) is not spared the guard: it opens, right after its simulated-mode 404, with the form-accepting
 * one, `refuseCrossSiteAcceptingForms`, which keeps the cross-site rule and relaxes only the content type (with its one
 * option, `siblingsOf`, a literal parent domain, also a sibling host's same-site form navigation), and which the
 * scan accepts under that name nowhere else (./route-scan.ts `RootScanner.opensWithGuard`; the fixture's
 * `simulator/gate/route.ts`). Names are matched, not modules (`gateName`): an app module that re-exports it as
 * `refuseCrossSite` passes as the strict guard anywhere, as any function exported under that name always has.
 */
export const MUTATION_GUARD: MutationGuard = {
    reason:
        "A person's session is a cookie the browser attaches by itself: a page on another origin of the same site (a " +
        'sibling subdomain) can make it send a text/plain or form POST, with no CORS preflight, that runs as the person. ' +
        'The guard refuses a cross-site Sec-Fetch-Site (403) and a POST, PUT or PATCH that is not application/json (415).',
    exemptPrefixes: {
        'webhooks/': {
            reason: 'a webhook sender, verified by its signature or the shared secret, which sends no session cookie',
            mustMatch: WEBHOOK_WRAPPERS,
        },
        'service/': {
            reason: 'a service caller, verified by its token in its own header, which sends no session cookie',
            mustMatch: SERVICE_CALLER,
        },
    },
    exemptFiles: {
        'simulator/[...path]/route.ts': {
            reason:
                "the Simulator's own handler, simulated mode only, which runs the guard where the scan cannot see it " +
                '(the route loads it with import() after its 404)',
            mustMatch: SIMULATED_404,
        },
        'storage-upload/route.ts': {
            reason:
                "the simulated upload endpoint, simulated mode only, which takes a form or a file's bytes and is " +
                'authenticated by the HMAC fields of a target an authorized route minted',
            mustMatch: SIMULATED_404,
        },
    },
}

/** The framework's policy, as the scan takes it. An app's own exemptions are added by `policyWithApp` (./app-exemptions.ts). */
export const FRAMEWORK_POLICY: ScanPolicy = {
    exemptPrefixes: EXEMPT_PREFIXES,
    exemptFiles: EXEMPT_FILES,
    requiredAlongside: REQUIRED_ALONGSIDE,
    hint: NON_SESSION_HINT,
    mutationGuard: MUTATION_GUARD,
}

/** A runtime check of the `Gate` shape: an exemption map is data, and a type is not present when a scan runs. */
export function isGate(gate: unknown): gate is Gate {
    if (typeof gate !== 'object' || gate === null || !('kind' in gate)) return false
    if (gate.kind === 'opens-with-simulated-404') return true
    if (gate.kind === 'reads-only') {
        // A map of an import's exported name (not a dotted callee) to the module it is pinned to (`isPin`). The list
        // this used to be fails too: an array's keys are its indexes, never identifiers.
        if (!('names' in gate) || typeof gate.names !== 'object' || gate.names === null) return false
        const entries = Object.entries(gate.names)
        return entries.length > 0 && entries.every(([name, module]) => IDENTIFIER.test(name) && isPin(module))
    }
    if (gate.kind !== 'wrapped-by' && gate.kind !== 'calls') return false
    const kind = gate.kind
    return (
        'callees' in gate &&
        Array.isArray(gate.callees) &&
        gate.callees.length > 0 &&
        gate.callees.every(
            (callee: unknown) =>
                (typeof callee === 'string' && callee.length > 0) || (kind === 'calls' && isKitCallee(callee)),
        )
    )
}

/** A JavaScript identifier, as an export's or a member's name is written. */
const IDENTIFIER = /^[A-Za-z_$][\w$]*$/

/** The fields a pinned callee may have. */
const KIT_CALLEE_KEYS: readonly string[] = ['kitFile', 'name', 'member', 'reach']

/** A source file's path in the kit's package directory: no package name, no `#`, and a source extension. */
const KIT_SOURCE_FILE = /^[^@#]+\.[cm]?[jt]sx?$/

/**
 * A `calls` gate's pinned callee (./route-scan.ts `KitCallee`): `kitFile` a source file's path in the kit's package
 * directory as `isPin` allows one (`src/adapters/index.ts`, never a subpath such as `@sssb/kit/adapters/index`, which
 * no call's key can match), `name` an identifier, `member`, when present, one too, `reach` a non-empty string, and no
 * other field.
 */
function isKitCallee(callee: unknown): callee is KitCallee {
    if (typeof callee !== 'object' || callee === null || Array.isArray(callee)) return false
    const { kitFile, name, member, reach } = callee as Record<string, unknown>
    return (
        Object.keys(callee).every((key) => KIT_CALLEE_KEYS.includes(key)) &&
        isPin(kitFile) &&
        KIT_SOURCE_FILE.test(kitFile) &&
        typeof name === 'string' &&
        IDENTIFIER.test(name) &&
        (member === undefined || (typeof member === 'string' && IDENTIFIER.test(member))) &&
        (reach === undefined || (typeof reach === 'string' && reach.trim() !== ''))
    )
}

/**
 * A `reads-only` gate's pin for one name (./route-scan.ts `ImportSource`): a non-empty string, either a specifier that
 * is not relative (`next/headers`, `@acme/ui`) or an app-relative path with its extension (`src/lib/cors.ts`), with
 * `/` separators and no `.` or `..` segment, no leading `/` or `./`, no backslash and no surrounding space. A relative
 * specifier would mean another module from each importing file, so it is never one.
 */
function isPin(module: unknown): module is string {
    if (typeof module !== 'string' || module.trim() !== module || module.includes('\\')) return false
    // An empty segment refuses an empty pin, a leading `/` and a doubled one alike.
    return module.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..')
}
