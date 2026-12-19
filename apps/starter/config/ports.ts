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
    // No model calls: set 'anthropic' when the app adds one (cutover: llm-key)
    llm: 'none' as 'anthropic' | 'none',
    // cutover: email-outbound — invitations, notifications, digests
    email: 'mailgun' as 'mailgun' | 'none',
    // No inbound email route: set 'mailgun' when the app adds /api/webhooks/email (cutover: email-inbound)
    inboundEmail: 'none' as 'mailgun' | 'none',
    // Each job's handler runs in the server, within its time limit, so no CodeBuild project is needed. A job that a
    // schedule or a retry starts runs inside the scheduled tick, so a long one starves the tick's later work (the
    // app guide's job rules); 'codebuild' (cutover: job-runner) runs each job as a build instead, completed through
    // a jobs webhook route
    jobs: 'in-process' as 'codebuild' | 'in-process' | 'none',
    // No object storage: set 's3' when the app stores files, and SssbApp builds its bucket (cutover:
    // cloud-accounts); 's3-compatible' keeps them in another store (R2, MinIO, B2) and builds none (cutover:
    // storage-compatible-store). With 'none' a person gets no copy of their data and no erasure is logged, so a
    // database restore brings erased people back.
    storage: 'none' as 's3' | 's3-compatible' | 'none',
}
