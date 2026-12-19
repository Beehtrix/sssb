/**
 * Which of SSSB's optional ports this app uses, `params.ports` (./params.ts); infra/ (SssbApp) sets LLM_PROVIDER,
 * EMAIL_PROVIDER, INBOUND_EMAIL_PROVIDER, JOBS_RUNNER and STORAGE_PROVIDER from it. `none` leaves the port absent:
 * real mode requires none of its settings (and its cutover row does not apply), and a call through it fails naming the
 * switch. Never fill an unused port's settings with placeholder values instead. The simulated world leaves a `none`
 * port out too: `pnpm dev` and the e2e builds serve none of its calls, and the static demo offers no copy of a person's
 * data under storage `none`.
 *
 * In a file of its own because the identity seam (`src/app-config/identity.ts`) hands it to SSSB as `ports`, and the
 * static demo's browser bundle reads it there: importing `params` would put every parameter in it.
 */
export const ports = {
    // cutover: llm-key — the assistant
    llm: 'anthropic' as 'anthropic' | 'none',
    // cutover: email-outbound — invitations, notifications, digests
    email: 'mailgun' as 'mailgun' | 'none',
    // cutover: email-inbound — /api/webhooks/email
    inboundEmail: 'mailgun' as 'mailgun' | 'none',
    // cutover: job-runner — 'codebuild' (a build per job, completed through /api/webhooks/jobs), 'in-process'
    // (the job's handler runs in the server, within its time limit), or 'none'
    jobs: 'codebuild' as 'codebuild' | 'in-process' | 'none',
    // cutover: cloud-accounts — attachments, uploads, the ticket export's artifacts
    storage: 's3' as 's3' | 's3-compatible' | 'none',
}
