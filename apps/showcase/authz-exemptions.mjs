/**
 * The showcase's own authorization exemptions, read by SSSB's conformance suite (its `authz-mutations` check,
 * `@sssb/kit/authz/app-exemptions`): the pages that pass without calling `authorize(...)` because they read nothing
 * org-scoped, each with its reason and the gate it rests on. A `reads-only` gate maps each import the page may name,
 * besides inert values and SSSB's page allow-list, to the module it must come from. Keys under `outsideApi` are relative to `src/app`, matched by URL
 * (a route group's segment is dropped). Every other page of the showcase reads nothing or authorizes
 * (safeinsights/sssb#221).
 */
export default {
    outsideApi: {
        files: {
            // The root locale layout and the (protected) group's layout share this URL. The root one names nothing the scan
            // counts and the (protected) one authorizes, so neither needs the entry; the (account) group's layout, which
            // frames the security page for a person who is signed in, does not authorize.
            '[locale]/layout.tsx': {
                reason:
                    "The page frame's parts for the caller (frameGlueProps): the caller's own teams, which the session " +
                    "gives (listMyOrgs), the seed's tenants, the instance's own list, not an org's data (findTenant), and " +
                    "whether the caller's own abilities let them approve personal-data requests, a UI check that decides " +
                    "what the nav offers, not what is read (canInActiveOrg), and, in real mode, the provider's own user " +
                    "menu, built from the caller's name and email. The scan counts the helper by name and does not read it: " +
                    '`frame-glue-props.test.tsx` pins every name it imports and its one use of `auth`. The (account) layout hands them to a person who is ' +
                    'signed in only.',
                mustMatch: {
                    kind: 'reads-only',
                    names: { frameGlueProps: 'src/app/[locale]/(protected)/frame-glue-props.tsx' },
                },
            },
            '[locale]/signin/page.tsx': {
                reason:
                    "Signed out by definition. In simulated mode the dev picker lists the simulated world's people " +
                    "(listAllPeople, the fake auth adapter's world) with their tenants' names (findTenant, the seed), so a " +
                    "developer can become any of them: the world, not an org. In real mode the provider's form renders " +
                    'instead.',
                mustMatch: {
                    kind: 'reads-only',
                    names: { findTenant: '@app/seed', listAllPeople: '@sssb/kit/adapters/fake/auth' },
                },
            },
            '[locale]/simulator/actors/[actor]/page.tsx': {
                reason:
                    "The Simulator's actor frame, simulated mode only (its first line is notFound() in real mode). " +
                    "isActorId checks the URL's actor id against the seam's list of actors: no data.",
                mustMatch: { kind: 'reads-only', names: { isActorId: 'src/app-config/actors.ts' } },
            },
        },
    },
}
