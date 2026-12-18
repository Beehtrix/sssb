# Recipe: formal e-signature (Zoho Sign / DocuSign)

SSSB ships the **access-gate** class (`@sssb/kit/core/gates`) with **clickwrap agreements**
as the worked example: a gate is a condition an actor must satisfy before proceeding, with a scope, a behavior
(block/advisory), and a **resolution flow**. Clickwrap resolves the gate _in-app_ — the user reads the terms
and clicks Accept, and an append-only `agreement_acceptances` row clears it.

**Formal e-signature is the same gate class with an _externally-resolved_ resolution flow.** Instead of
an in-app button, clearing the gate requires a signing ceremony performed by a third-party vendor
(Zoho Sign, DocuSign, Adobe Sign), which reports completion back asynchronously. Nothing here is built;
this page is the deliverable (the round-2 doctrine: known patterns get written down, not built early —
see `docs/development-approach.md` and the sms-twilio / web-push recipes this one copies).

Crucially, **this needs no new integration class.** After signed outbound webhooks and the
inbound-webhook seam, SSSB already teaches every mechanic a signing vendor needs:
outbound API call → inbound verified webhook → state machine → signed artifact. E-sign is those exact
pieces wired to a new logo. Building it into SSSB would demonstrate an existing class twice.

## The shape: an externally-resolved gate

```
 in-app gate pending ─▶ user starts ceremony ─▶ OUTBOUND call to vendor (create envelope)
        ▲                                                   │
        │                                                   ▼
        │                                       vendor hosts the signing ceremony
        │                                                   │
        └──── gate clears when signed ◀── INBOUND webhook (verified) ── vendor: "completed"
                        │
                        ▼
             signed PDF pulled to storage (the signed ARTIFACT)
```

Every arrow is an existing seam, and every piece of the rider is **your app's**: the vendor fails both of SSSB's tests
for vendor code (`docs/development-approach.md`, "What SSSB ships"), and only your app's code calls it, so its port, its
adapters, its gate, its tables and its routes live under `apps/<app>/` (`docs/recipes/app-owned-adapter.md`, §1). SSSB's
evaluator runs the gate, but your protected layout is what calls it, with the gates your app hands it (§1 below);
nothing of SSSB's calls the vendor.

- **Outbound "create envelope"** — a plain authenticated `fetch` to the vendor (or its SDK), made only by your
  real adapter, the shape SSSB's real email adapter already has (`packages/kit/src/adapters/real/email.ts`, in SSSB's
  repository). Not
  even the signed-egress machinery is needed for the _request_; that machinery is the model for the _inbound_
  verification.
- **Inbound "envelope completed" webhook** — verified the way the Mailgun inbound signature
  (`@sssb/kit/service-auth/mailgun`) or the job webhook (`@sssb/kit/service-auth/webhook`) is: the vendor's HMAC or
  signature checked through the port (`esign.verifyWebhook`, §2, since only `adapters/real/` reads the secret) before
  anything else reads the body, 404/401 fail-closed. SSSB's HMAC verifier, `verifyStandardWebhookSignature`
  (`@sssb/kit/service-auth/standard-webhooks`), checks only the Standard Webhooks scheme (`@sssb/kit/service-auth/webhook`
  checks a shared secret in a header): unless your vendor signs that way, write its scheme in
  `apps/<app>/src/adapters/real/esign.ts` with `node:crypto`, comparing in constant time. Put the route outside SSSB's
  `webhooks/` prefix (say `apps/<app>/src/app/api/esign/webhook/route.ts`): that prefix's exemption admits only SSSB's
  own three wrappers, and an entry of yours may not overlap it. The route acts as no person, so it calls no
  `authorize(...)` and is named in your `authz-exemptions.mjs`, its gate the verifying call
  (`{ kind: 'calls', callees: ['esign.verifyWebhook'] }`); being a mutation outside SSSB's machine prefixes, it still
  opens with SSSB's cross-site guard (`withPortErrors`), which a vendor's server-to-server POST passes only as
  `application/json`: confirm your vendor sends JSON (an XML or form delivery gets a 415). The status change and its audit row commit together,
  `recordAuditEventIn` inside the `withTenant` that makes the change (the app guide's "Data"). The conformance suite's
  `authz-mutations` check judges both (the app guide's "Authorization").
- **State machine** — the envelope's lifecycle (`created → sent → viewed → signed | declined | voided`)
  is the `@sssb/kit/core/state-machine` pattern the jobs lifecycle already uses. Illegal hops 409; terminal
  transitions are idempotent (vendors retry — the redelivery lesson).
- **Signed artifact** — the completed PDF is pulled into storage through SSSB's `storage` port
  (`@sssb/kit/ports/storage`) and its key recorded on your own row (§3), so a signed document is a first-class,
  downloadable artifact with tenant isolation, exactly like an export.

## 1. The gate wiring is already there — use the seam, don't fork it

SSSB's gate evaluator (`@sssb/kit/core/gates`) is domain-agnostic on purpose. A signature requirement is a new
gate, built beside the agreement gates `gatesForAgreements` (`@sssb/kit/core/agreements`) builds, by a pure module of
your app's. `GateFacts`, the bag of facts SSSB's riders read, names only SSSB's keys; widening it from your app takes
a TypeScript module augmentation of the kit's type, global to your program, so the rider takes this actor's pending
requirement ids as an argument instead and its predicate reads them from there:

```ts
// apps/<app>/src/domain/e-sign.ts (NEW, pure) — the rider, shaped like SSSB's agreements rider
import type { Gate } from '@sssb/kit/core/gates'

export interface SignatureRequirement {
    id: string
    envelopeId: string | null // null until the ceremony is created with the vendor
    title: string
    status: 'pending' | 'sent' | 'signed' | 'declined'
}

/** `awaiting`: the ids of the requirements THIS actor has still to sign, read per request (§3). */
export function gatesForSignatures(
    reqs: SignatureRequirement[],
    awaiting: ReadonlySet<string>,
    locale: string,
): Gate[] {
    return reqs.map((r) => ({
        id: `signature:${r.id}`,
        scope: 'all',
        behavior: 'block',
        // Unlike clickwrap (resolved IN the layout), e-sign resolves on its OWN route: the ceremony
        // launcher, a page OUTSIDE (protected), whose layout would cover it with this very gate.
        resolutionPath: `/${locale}/sign`,
        pending: () => awaiting.has(r.id),
    }))
}
```

Your protected layout assembles the facts and calls `evaluateGates` **once** over ALL registered gates — agreement gates
first, then signature gates, `[...gatesForAgreements(current), ...gatesForSignatures(reqs, awaiting, locale)]`, with
SSSB's agreement facts. The generated app's layout evaluates no gates, so this is code you add; the showcase's
(`apps/showcase/src/app/[locale]/(protected)/layout.tsx`, in SSSB's repository) is the worked example. That layout
renders an interstitial only for an agreement gate, by looking the blocker's id up among the pending agreements; yours
branches on the blocker's id prefix, and for a `signature:` gate renders a **"Start signing" launcher** (not an Accept
button) that links to `resolutionPath`. Keep agreements first: blocking gates sort before advisory ones but keep their
order among themselves, and the layout renders only the first. This is the one place e-sign differs from clickwrap: the
resolution flow is a redirect to a vendor-hosted ceremony, not an in-place acceptance. The launcher page
(`apps/<app>/src/app/[locale]/sign/page.tsx`) sits outside `(protected)`, as sign-in and accept-invite do, so it
resolves the signed-in person itself (sending a signed-out visitor to sign in) and authorizes its read on a subject of
your app's (an `AppSubjectType` such as `SignatureRequirement`). It creates nothing: a page render is a read, which any
link, another site's included, can trigger. It renders a "Start signing" button that POSTs to a route of yours
(`apps/<app>/src/app/api/esign/envelopes/route.ts`, inside `withPortErrors`, authorized), which creates the envelope and
answers its `ceremonyUrl`, and the browser then navigates there.

## 2. Sketch the vendor seam (a port, because it wraps a vendor)

Unlike agreements (port-less, SSSB's own state), e-sign wraps a vendor, so it earns a port under the app guide's rule
(a vendor SDK only in `adapters/real/`). Scaffold it with `/sssb:new-port esign`
(`plugins/sssb/commands/new-port.md`), which writes the files `docs/recipes/app-owned-adapter.md` lays out. Sketch
only — do not build:

```ts
// apps/<app>/src/ports/esign.ts (SKETCH)
export interface CreateEnvelopeInput {
    documentPdf: Uint8Array // or a storage key the vendor pulls
    signerEmail: string
    signerName: string
    subject: string
    /** Our correlation id — echoed back on the webhook so we can resolve the tenant/gate. */
    metadata: { requirementId: string; tenantId: string }
}
export interface EnvelopeHandle {
    envelopeId: string
    /** The vendor-hosted ceremony URL the launcher redirects the signer to. */
    ceremonyUrl: string
}
export interface EnvelopeEvent {
    envelopeId: string
    status: 'sent' | 'viewed' | 'signed' | 'declined' | 'voided'
    metadata: { requirementId: string; tenantId: string }
}
export interface EsignPort {
    createEnvelope(input: CreateEnvelopeInput): Promise<EnvelopeHandle>
    /** Check a webhook delivery's signature against the vendor's secret, and read its event; null when it fails. */
    verifyWebhook(headers: Headers, rawBody: string): Promise<EnvelopeEvent | null>
    /** Pull the completed signed PDF (called from the webhook handler after `signed`). */
    fetchSignedDocument(envelopeId: string): Promise<Uint8Array>
}
```

- **Fake** (`apps/<app>/src/adapters/fake/esign.ts`): a Simulator counterparty, the
  outbound-webhook/actors precedent. It records the "envelope" (in memory pinned on `globalThis`, or in your own
  table: `docs/recipes/app-owned-adapter.md`, §4), and a Simulator tab your app registers (`tabs` in
  `apps/<app>/src/app-config/simulator.ts`, its route a Simulator-only one behind the simulated-mode 404) shows a
  **"sign as counterparty"** button that calls the SAME inbound webhook intake the real vendor would — so the demo
  drives the real resolution path, never a spoofed state write (the inbound-email honesty rule). The button's
  delivery is signed with a fixed fake secret, which the fake's `verifyWebhook` checks, so the route's refusal of a bad
  signature is exercised offline too. The fake
  `fetchSignedDocument` returns a generated placeholder PDF so the signed artifact is always real and downloadable
  (the "no dead download link" invariant).
- **Real** (`apps/<app>/src/adapters/real/esign.ts`): the ONLY file allowed to `import '@zoho/…'` / the DocuSign
  SDK; name the SDK in your app's `sssb.vendors` if SSSB's list does not match it. Its variables go in your
  `apps/<app>/src/adapters/real/index.ts`'s `REQUIRED_ENV`, which throws `CutoverPendingError`
  (`@sssb/kit/ports/errors`) until its cutover row is filled, like every real adapter.

## 3. Persistence (an app migration, tenant RLS per the app's first one)

App migrations live in `apps/<app>/src/app-config/db/migrations/`, numbered 1001 and up, each new tenant table copying
the RLS pattern of the generated app's `1001_items.ts`, its isolation proofs in
`apps/<app>/src/app-config/db/rls-proofs.ts` (the app guide's "Data").

- `signature_requirements` (tenant-scoped; who must sign what — the gate's backing rows), carrying the
  `envelopeId`, `status`, and the signed PDF's storage key once signed.
- The signing lifecycle transitions are **append-only history** (the privilege pattern of SSSB's
  `agreement_acceptances` and `audit_events`: SELECT/INSERT only) so a completed signature can never be silently
  rewritten. The signed PDF is an ordinary object in the app's bucket, under a key the row records — no new storage
  machinery.
- Both tables name a person, so classify them in `apps/<app>/src/app-config/personal-data.ts` in the change that
  creates them (`docs/recipes/personal-data.md`). The append-only history needs a generated eraser
  (`createPersonEraser`, `@sssb/kit/db/person-eraser`), its entry saying `eraser: 'generated'`, proved with
  `provePersonEraser` in `apps/<app>/src/app-config/db/rls-proofs.ts`; the RLS coverage check fails one nothing proves.
- A signed document is usually evidence, which the inventory keeps with the person cut out of its row, as the app guide
  says of records; decide whether yours is, and only if it is purely the person's own does the `erase` hook delete
  the PDF from storage. Either way the person's copy of their data holds it, through the `export` hook's `files`,
  since the inventory exports columns only. Key the object by the requirement's id, never the person's.

Agreements are TENANT-level; signature requirements are typically **per-user** (each signer signs their
own copy), so `signature_requirements` carries a `user_id` (opaque, the jobs/notifications convention),
not just a tenant. Decide org vs tenant scope per the instance's document (a company-wide NDA is
tenant-level; a per-project SOW is org-level) — the same scoping decision SSSB's agreements migration
(`packages/kit/src/db/migrations/0013_agreements.ts`, in SSSB's repository) recorded.

## 4. Cutover rows

Add a `zohoSign` (or `docusign`) block to your app's `apps/<app>/config/params.ts`, following the existing shape
(plain values for non-secret identifiers, `*Name` for the _name_ of a secret — never a secret value):

```ts
zohoSign: {
    accountId: 'PLACEHOLDER_ZOHO_SIGN_ACCOUNT_ID', // non-secret identifier
    baseUrl: 'PLACEHOLDER_ZOHO_SIGN_BASE_URL', // region endpoint, e.g. https://sign.zoho.com
    apiKeySecretName: 'PLACEHOLDER_ZOHO_SIGN_API_KEY_NAME', // Secrets Manager NAME, not the value
    webhookSecretName: 'PLACEHOLDER_ZOHO_SIGN_WEBHOOK_SECRET_NAME',
},
```

Cutover-checklist row template (`docs/cutover-checklist.md`), matching that table's actual columns
(`Status | Item | What it is | What unlocks it | Deferred verification` — copy the `email-outbound`
row format exactly):

| Status | Item             | What it is                                                                                               | What unlocks it                | Deferred verification                                                                                                                                                                                                                               |
| ------ | ---------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ⬜     | `esign-provider` | Zoho Sign / DocuSign account + API key + webhook signing secret (names in `apps/<app>/config/params.ts`) | you provision a vendor account | Real envelope creation through `apps/<app>/src/adapters/real/esign.ts`; a signing ceremony completed by a real signer; the inbound `POST /api/esign/webhook` verifies and pulls the signed PDF into storage, its key on the requirement, end-to-end |

The webhook secret rides the existing verified-inbound pattern; no new secret _class_ — it's the
Mailgun/webhook shared-secret pattern with a different value, read in `apps/<app>/src/adapters/real/` like the API key.

## 5. What you do NOT build

- No new state-machine engine — reuse `@sssb/kit/core/state-machine`.
- No new webhook-verification class — the vendor's signature check is the shape of SSSB's verified inbound routes,
  written for the vendor's scheme in your real adapter.
- No new storage machinery — the signed PDF is an object in the app's bucket, through SSSB's `storage` port.
- No change to anything of SSSB's — the gate evaluator is used as it is; your app adds a `gatesFor…` bridge and the
  facts it reads.

That is the whole point of the gate class: e-sign is a rider, not a rebuild.
