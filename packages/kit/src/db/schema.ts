import type { AppTables } from '@sssb/app-config/db/schema'
import type { ColumnType, Generated } from 'kysely'
import type { AuditDetail } from './audit'

// The FRAMEWORK's tables. Kept in lockstep with packages/kit/src/db/migrations (kysely-codegen regeneration against
// embedded-postgres arrives with the contract-test job). The app's tenant-scoped tables register
// through the seam (src/app-config/db/schema.ts AppTables), merged into `DB` below (ADR-0012).
interface TenantsTable {
    id: Generated<string>
    slug: string
    name: string
}

interface OrganizationsTable {
    id: Generated<string>
    tenant_id: string
    slug: string
    name: string
    /**
     * The identity provider's id for the one organization this row stands for, or null while it is unbound (migration
     * 0026, safeinsights/sssb#438). Under the provider org source a person stands in the row only through that
     * organization; an unbound row gives no one standing. Written only by the table's owner (an operator, or
     * the simulated world's seed); a request holds no grant on it.
     */
    provider_org_id: ColumnType<string | null, string | null | undefined, string | null>
    /**
     * The org's display time zone, an IANA name, or null when it has none (migration 0027, safeinsights/sssb#454): the
     * org layer of `@sssb/kit/core/time-zone`. Display only. A request (an org admin's) writes it through
     * `setOrgTimeZone` (../db/org-time-zone.ts); a new row starts without one.
     */
    time_zone: ColumnType<string | null, never, string | null>
}

interface JobsTable {
    id: Generated<string>
    tenant_id: string
    /** Nullable like an app product table’s org_id — RLS still contains every row; the app filters by the
     *  active org. */
    org_id: string | null
    kind: string
    /** Opaque handler input; jsonb round-trips as a parsed object on both pglite and real Postgres. */
    payload: unknown
    status: Generated<string>
    result_key: string | null
    error: string | null
    /** The user id of the person who submitted it; null for a scheduled or service job (0017_job_requester). */
    requested_by: Generated<string | null>
    /** Which attempt this row is, from 1 (0019_job_attempts). */
    attempt: Generated<number>
    /** The first attempt's id on a retry; null on attempt 1 (0019_job_attempts). */
    retry_of: Generated<string | null>
    /** When a retry waiting out its backoff may run; null on every other row (0019_job_attempts). */
    run_after: Generated<Date | string | null>
    /** The runner's own id for the run (a CodeBuild build id, or `starting`); null when none recorded one (0020). */
    runner_ref: Generated<string | null>
    created_at: Generated<string>
    updated_at: Generated<string>
}

interface JobStatusChangesTable {
    id: Generated<string>
    tenant_id: string
    job_id: string
    status: string
    message: string | null
    at: Generated<string>
}

interface AuditEventsTable {
    id: Generated<string>
    tenant_id: string
    /** The org the audited action happened in. NOT NULL — every audited mutation is org-scoped (0008). */
    org_id: string
    /** Opaque actor id (no users table) — same convention as jobs / service_keys. */
    actor_user_id: string
    /** App-defined verb, e.g. `membership.invited`, `job.submitted` (text; never a UI literal). */
    action: string
    /** The ability SubjectType the action targeted, e.g. `Job`, `Membership`. */
    subject_type: string
    /** The affected row's id. Null only for a hypothetical action with no single subject row. */
    subject_id: string | null
    /** Which kind of credential the actor used (`inbound-email`, `service-key`, an app's kind); NULL = not recorded (0014). */
    credential_kind: string | null
    /** WHICH credential (a token id, a key id), never a secret; NULL for a session or not recorded (0014). */
    credential_id: string | null
    /**
     * WHY, as codes and counts; jsonb, round-trips as a parsed object; NULL = none recorded (0016). The
     * shape the two writers write after checking it (@sssb/kit/db/audit AuditDetail). A row inserted any
     * other way was not checked, so a reader renders it as text and trusts nothing in it.
     */
    detail: AuditDetail | null
    at: Generated<string>
}

interface JobSchedulesTable {
    id: Generated<string>
    tenant_id: string
    /** The team the schedule belongs to. NOT NULL — single-org scope, an app-level filter (0009). */
    org_id: string
    /** The JobKind spawned on each fire (packages/kit/src/core/jobs.ts). `text` in the DB; validated at the boundary. */
    kind: string
    /** The timing rule (packages/kit/src/core/schedules.ts ScheduleSpec) — jsonb, parsed by parseScheduleSpec. */
    spec: unknown
    /** Precomputed next fire time. No DB default — always supplied (seed/scheduler); insert a Date or
     *  ISO string, reads back as a Date on both engines (normalised via toIso / new Date()). */
    next_run_at: Date | string
    enabled: Generated<boolean>
    /** Spawns in a row that failed inside the spawn transaction; 0 once one commits (0021_schedule_failures). */
    failure_count: Generated<number>
    /** The latest such failure's message; null once a spawn commits again (0021_schedule_failures). */
    last_error: Generated<string | null>
    /** Opaque creator id (no users table) — same convention as jobs / service_keys. */
    created_by: string
    created_at: Generated<string>
}

interface WebhookEndpointsTable {
    id: Generated<string>
    tenant_id: string
    /** The team that owns the endpoint. NOT NULL — single-org scope, an app-level filter (0010). */
    org_id: string
    url: string
    /** Shared HMAC secret (plaintext — template simplicity, see decision log). Shown once on create. */
    secret: string
    /** jsonb array of WebhookEventKind strings the endpoint subscribes to (packages/kit/src/core/webhook-events.ts). */
    event_kinds: string[]
    enabled: Generated<boolean>
    /** Opaque creator id (no users table) — same convention as jobs / service_keys. */
    created_by: string
    created_at: Generated<string>
}

interface WebhookDeliveriesTable {
    id: Generated<string>
    tenant_id: string
    endpoint_id: string
    /** The WebhookEventKind that produced this delivery (packages/kit/src/core/webhook-events.ts). */
    event_kind: string
    /** The event payload — jsonb, round-trips as a parsed object on both engines. */
    payload: unknown
    /** pending → failed → delivered | dead (the retry state machine — see migration 0010). */
    status: Generated<string>
    attempt_count: Generated<number>
    /** When the drain should (re)attempt. No DB default — supplied at enqueue; a Date or ISO string,
     *  reads back a Date on both engines (normalised via toIso / new Date()). */
    next_attempt_at: Date | string
    last_error: string | null
    created_at: Generated<string>
    delivered_at: Date | string | null
}

interface NotificationsTable {
    id: Generated<string>
    tenant_id: string
    /** The org the notification belongs to. NOT NULL — org-scoped like audit_events (0011). */
    org_id: string
    /** Opaque recipient actor id (no users table) — same convention as jobs / service_keys. */
    recipient_user_id: string
    /** App-defined NotificationKind (packages/kit/src/core/notifications.ts); `text` here, validated at the seam. */
    kind: string
    /** The kind's payload (packages/kit/src/core/notifications.ts) — jsonb, round-trips as a parsed object. */
    payload: unknown
    /** Null while unread; the read instant once marked (the bell counts read_at IS NULL). */
    read_at: Date | string | null
    created_at: Generated<string>
}

interface NotificationPrefsTable {
    id: Generated<string>
    tenant_id: string
    /** The org the pref is scoped to. NOT NULL — org-scoped like the notification it governs (0011). */
    org_id: string
    /** Opaque owner id (no users table) — the user who alone may read/change this pref. */
    user_id: string
    /** NotificationKind × NotificationChannel this row toggles (packages/kit/src/core/notifications.ts). */
    kind: string
    channel: string
    /** The toggle. A row exists ONLY to override the default-on posture (enabled = false is an opt-out). */
    enabled: boolean
    created_at: Generated<string>
    updated_at: Generated<string>
}

interface InboundEmailsTable {
    id: Generated<string>
    tenant_id: string
    /** NULLable — an inbound message is filed under a tenant but org resolution may fail (0012). */
    org_id: string | null
    from_email: string
    to_email: string
    subject: Generated<string>
    /** Normalized plain text (packages/kit/src/core/inbound-email.ts strips quoted reply chains minimally). */
    body_text: Generated<string>
    body_html: string | null
    /** The registered handler slug that processed the message; NULL when no handler matched the slug. */
    handler: string | null
    /** received | handled | unmatched | failed (the intake outcome — see migration 0012). */
    status: Generated<string>
    error: string | null
    /**
     * Names the message across deliveries: the SHA-256 (hex) of the recipient and the `Message-Id`; NULL when the
     * delivery carried none. Unique per tenant (0032).
     */
    message_key: string | null
    /** When intake called the handler (a compare-and-set just before the call); NULL while none has been (0032). */
    handler_started_at: string | null
    created_at: Generated<string>
}

interface AgreementsTable {
    id: Generated<string>
    tenant_id: string
    /** 'tos' | 'privacy' | 'custom' (packages/kit/src/core/agreements.ts). TENANT-scoped — NO org_id: an agreement
     *  applies to everyone in the tenant, not per-team (a deliberate deviation from the org-scoped
     *  default; see migration 0013 + the decision log). */
    kind: string
    /** Increments IN PLACE on a version bump — the row id is stable; an acceptance below this is pending. */
    version: Generated<number>
    title: string
    /** The agreement text — markdown, rendered simply. World CONTENT (like a note body), NOT a UI string. */
    body_md: string
    /** 'block-all' | 'advisory' (packages/kit/src/core/agreements.ts AgreementGating) — the gate behavior as data. */
    gating: string
    /** When this version took effect (set on create and on each bump). */
    effective_at: Generated<string>
    created_at: Generated<string>
}

interface AgreementAcceptancesTable {
    id: Generated<string>
    tenant_id: string
    agreement_id: string
    /** DENORMALIZED — the version accepted, so it survives later edits/bumps of the agreement row. */
    agreement_version: number
    /** Opaque actor id (no users table) — same convention as jobs / service_keys / notifications. */
    user_id: string
    accepted_at: Generated<string>
    /** Minimal capture context (user-agent etc) — jsonb, round-trips as a parsed object. */
    metadata: Generated<unknown>
}

interface PersonalDataRequestsTable {
    id: Generated<string>
    tenant_id: string
    /** `erase` | `export` (CHECK, 0023). TENANT-scoped, no org_id: a person spans the tenant's teams. */
    kind: string
    /** `requested` | `held` | `paused` | `running` | `settling` | `done` | `cancelled` | `blocked` | `expired` (CHECK). */
    state: Generated<string>
    /** The identity provider's id of the person; NULL once an erase is done, or an ended export's copies are gone. */
    subject_user_id: string | null
    /** The person's addresses (`text[]`); NULL once an erase is done, or an ended export's copies are gone. */
    subject_emails: string[] | null
    /** The findable evidence pseudonym, `erased:<uuid>`; set on an erase. */
    pseudonym: string | null
    /** The random token nothing finds again, `erased:<uuid>`; set on an erase, NULL once the request is finished. */
    unlinked: string | null
    /** Who asked: an actor id (the person, an operator, a service caller). */
    requested_by: string
    /** A short code (CHECK: `[a-z0-9._-]{1,64}`), never free text. */
    pause_reason: string | null
    /** A short code (CHECK: `[a-z0-9._-]{1,64}`), never free text. */
    last_error: string | null
    attempts: Generated<number>
    hold_until: Date | string | null
    next_run_at: Date | string | null
    /** An export's archive in storage. */
    artifact_key: string | null
    expires_at: Date | string | null
    created_at: Generated<string>
    updated_at: Generated<string>
    completed_at: Date | string | null
    /** An erasure's account after its first pass's `deleteAccount`: deleted, kept, absent or unknown (CHECK, 0025). */
    account_outcome: string | null
    /** The current pass's finished step-3 calls, `<team slug> <address>` (`text[]`, 0025); NULL outside a pass. */
    step3_done: string[] | null
    /** When the run first left the request to the replay after a restore, while it waits (0030). */
    replay_waiting_since: Date | string | null
}

/**
 * A tenant's replay after a backup restore under way (0034, safeinsights/sssb#401): how far its scan of the tenant's
 * values got. `after_sealed` is sealed (`sealReplayValue`), never a value in the clear.
 */
interface PersonalDataReplayScansTable {
    id: Generated<string>
    tenant_id: string
    /** A digest of the scan's reads, in order. */
    plan: string
    /** The read the scan is in, from 0. */
    read_index: Generated<number>
    /** The last key read in it, sealed; null at a read's start. */
    after_sealed: string | null
    done: Generated<boolean>
    started_at: ColumnType<Date | string, Date | string | undefined, Date | string>
    updated_at: ColumnType<Date | string, Date | string | undefined, Date | string>
}

/**
 * The inbound webhook verifiers' shared replay store (migration 0035, safeinsights/sssb#205): one row per claimed
 * message, keyed by the SHA-256 of its claim key, until `expires_at`. Not tenant-scoped, and not `app_user`'s: the
 * store writes it through the raw handle (../service-auth/replay-store.ts).
 */
interface WebhookReplayClaimsTable {
    key: string
    expires_at: ColumnType<Date | string, Date | string, Date | string>
}

/** A stale entry of the erasure log that the replay has read and verified (0034), and what its scan matched, sealed. */
interface PersonalDataReplayTargetsTable {
    id: Generated<string>
    tenant_id: string
    request_id: string
    /** The entry as the log holds it (`ErasureLogEntry`): keyed hashes, pseudonym and MAC. */
    entry: unknown
    found_sealed: string | null
    created_at: ColumnType<Date | string, Date | string | undefined, Date | string>
}

/**
 * One person in one team, as their own session recorded them (migration 0028, safeinsights/sssb#474): the people
 * directory's store. Unique per `(tenant_id, org_id, user_id)`.
 */
interface PeopleDirectoryTable {
    id: Generated<string>
    tenant_id: string
    org_id: string
    /** The identity provider's id of the person: never empty, never holding a `:` (CHECK). */
    user_id: string
    /** The team's provider binding when the row was written, or null under a fixed org source (0028 says why). */
    provider_org_id: string | null
    /** At most 200 characters (CHECK), or null. */
    name: string | null
    /** The primary address, only while the provider said it was verified; else null. */
    email: string | null
    first_seen_at: ColumnType<Date | string, Date | string | undefined, Date | string>
    last_seen_at: ColumnType<Date | string, Date | string | undefined, Date | string>
}

/** A personal API token (migration 0039, safeinsights/sssb#108): its hash, never the token. */
interface PersonalTokensTable {
    id: Generated<string>
    tenant_id: string
    /** The team the token acts in, in the row's own tenant. */
    org_id: string
    /** The person it acts as: never empty, never holding a `:` (CHECK). */
    user_id: string
    /** What the person called it: 1 to 100 characters (CHECK). */
    label: string
    /** SHA-256 of the whole token, as 64 lowercase hex digits (CHECK), unique across tenants. */
    token_hash: string
    created_at: ColumnType<Date | string, Date | string | undefined, never>
    expires_at: ColumnType<Date | string | null, Date | string | null | undefined, never>
    last_used_at: ColumnType<Date | string | null, Date | string | null | undefined, Date | string | null>
    revoked_at: ColumnType<Date | string | null, Date | string | null | undefined, Date | string | null>
    /** `owner`, `standing`, `member-removed`, `restore`, `second-factor`, `cap` or `app`, set with `revoked_at` (CHECK). */
    revoked_reason: ColumnType<string | null, string | null | undefined, string | null>
    /** Whether the minting session had passed a second factor (0044). Set at insert alone. */
    second_factor: ColumnType<boolean, boolean | undefined, never>
    /** Whether the restore guard has counted this revocation (0044). */
    revocation_noted: ColumnType<boolean, boolean | undefined, boolean>
}

/** A command-line login's one-time code (migration 0040, safeinsights/sssb#108): its hash, never the code. */
interface CliLoginCodesTable {
    id: Generated<string>
    tenant_id: string
    org_id: string
    user_id: string
    /** SHA-256 of the whole code, 64 lowercase hex digits (CHECK), unique across tenants. */
    code_hash: string
    /** The PKCE `S256` challenge, 43 base64url characters (CHECK). */
    code_challenge: string
    /** The loopback redirect the person approved. */
    redirect_uri: string
    label: string
    /** The token's life in days, 1 to 366, or null for none. */
    expires_in_days: number | null
    created_at: ColumnType<Date | string, Date | string | undefined, never>
    expires_at: ColumnType<Date | string, Date | string, never>
    /** Whether the approving session had passed a second factor (0044), for the token the trade issues. */
    second_factor: ColumnType<boolean, boolean | undefined, never>
}

/** The restore guard's counter, one row per tenant (0044, ../personal-token-restore-guard.ts). */
interface PersonalTokenRestoreGuardTable {
    tenant_id: string
    beat: ColumnType<string, string | number | undefined, string | number>
}

/** A device login's request (migration 0043, safeinsights/sssb#108): hashes of its codes, never the codes. */
interface DeviceLoginsTable {
    id: Generated<string>
    tenant_id: string
    device_code_hash: string
    user_code_hash: string
    /** What the CLI calls itself, shown on the approval page. */
    label: string
    /** SHA-256 of the network the CLI asked from, or null when the server could not know its address. */
    network_key: string | null
    interval_seconds: ColumnType<number, number, number>
    created_at: ColumnType<Date | string, Date | string, never>
    expires_at: ColumnType<Date | string, Date | string, never>
    last_polled_at: ColumnType<Date | string | null, Date | string | null | undefined, Date | string | null>
    /** The decision, written once (a trigger refuses a second). */
    org_id: ColumnType<string | null, string | null | undefined, string | null>
    user_id: ColumnType<string | null, string | null | undefined, string | null>
    token_label: ColumnType<string | null, string | null | undefined, string | null>
    expires_in_days: ColumnType<number | null, number | null | undefined, number | null>
    approved_at: ColumnType<Date | string | null, Date | string | null | undefined, Date | string | null>
    denied_at: ColumnType<Date | string | null, Date | string | null | undefined, Date | string | null>
    /** Whether the approving session had passed a second factor (0044), for the token the poll issues. */
    second_factor: ColumnType<boolean, boolean | undefined, boolean>
}

/** Fixed-window counters for the device login's caps (migration 0043). */
interface DeviceLoginRatesTable {
    tenant_id: string
    /** `poll:<network key>` or `lookup:<hash of a person's id>`. */
    bucket: string
    window_start: Date | string
    hits: number
}

interface ServiceKeysTable {
    id: Generated<string>
    tenant_id: string
    org_id: string
    /** Public key material (SPKI PEM). The private half never leaves the caller; NO RLS on this table. */
    public_key_pem: string
    created_at: Generated<string>
    revoked_at: string | null
    /** Why this key's tokens may carry no `aud`, and whose they are; NULL, the rule, is that they may not (0031). */
    no_audience_reason: string | null
}

// The composed schema: framework tables + the app's registered tables (AppTables, from the seam).
// Every existing `import type { DB }` keeps working.
export interface DB extends AppTables {
    tenants: TenantsTable
    organizations: OrganizationsTable
    jobs: JobsTable
    job_status_changes: JobStatusChangesTable
    service_keys: ServiceKeysTable
    audit_events: AuditEventsTable
    job_schedules: JobSchedulesTable
    webhook_endpoints: WebhookEndpointsTable
    webhook_deliveries: WebhookDeliveriesTable
    notifications: NotificationsTable
    notification_prefs: NotificationPrefsTable
    inbound_emails: InboundEmailsTable
    agreements: AgreementsTable
    agreement_acceptances: AgreementAcceptancesTable
    personal_data_requests: PersonalDataRequestsTable
    people_directory: PeopleDirectoryTable
    personal_tokens: PersonalTokensTable
    cli_login_codes: CliLoginCodesTable
    device_logins: DeviceLoginsTable
    device_login_rates: DeviceLoginRatesTable
    personal_token_restore_guard: PersonalTokenRestoreGuardTable
    personal_data_replay_scans: PersonalDataReplayScansTable
    personal_data_replay_targets: PersonalDataReplayTargetsTable
    webhook_replay_claims: WebhookReplayClaimsTable
}
