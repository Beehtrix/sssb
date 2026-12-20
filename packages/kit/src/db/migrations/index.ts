import { appMigrations } from '@sssb/app-config/db/migrations'
import type { Migration } from 'kysely/migration'
import * as m0001 from './0001_tenants'
import * as m0003 from './0003_organizations'
import * as m0004 from './0004_jobs'
import * as m0005 from './0005_service_keys'
import * as m0008 from './0008_audit_events'
import * as m0009 from './0009_job_schedules'
import * as m0010 from './0010_webhooks'
import * as m0011 from './0011_notifications'
import * as m0012 from './0012_inbound_email'
import * as m0013 from './0013_agreements'
import * as m0014 from './0014_audit_credential'
import * as m0015 from './0015_app_user_grant'
import * as m0016 from './0016_audit_detail'
import * as m0017 from './0017_job_requester'
import * as m0018 from './0018_organizations_write'
import * as m0019 from './0019_job_attempts'
import * as m0020 from './0020_job_runner_ref'
import * as m0021 from './0021_schedule_failures'
import * as m0023 from './0023_personal_data'
import * as m0024 from './0024_erase_held_notices'
import * as m0025 from './0025_erasure_account_outcome'
import * as m0026 from './0026_org_provider_binding'
import * as m0027 from './0027_org_time_zone'
import * as m0028 from './0028_people_directory'
import * as m0029 from './0029_audit_events_org_at_id_index'
import * as m0030 from './0030_personal_data_replay_wait'
import * as m0031 from './0031_service_key_no_audience'
import * as m0032 from './0032_inbound_email_redelivery'
import * as m0033 from './0033_organizations_update_slug'
import * as m0034 from './0034_personal_data_replay_progress'
import * as m0035 from './0035_webhook_replay_claims'
import * as m0036 from './0036_second_factor_sweep'
import * as m0037 from './0037_drop_second_factor_sweep'
import * as m0038 from './0038_audit_retention'
import * as m0039 from './0039_personal_tokens'
import * as m0040 from './0040_cli_login_codes'
import * as m0041 from './0041_audit_sign_ins'
import * as m0043 from './0043_device_logins'
import * as m0044 from './0044_personal_token_hardening'
import * as m0045 from './0045_login_sweep'
import * as m0046 from './0046_personal_token_cap_and_app_revoke'

/**
 * Static migration registry (no filesystem scanning — bundles cleanly into the Lambda migrator and
 * runs identically on pglite, embedded-postgres, and Aurora). Composes the FRAMEWORK migrations
 * (0001–0999) with the app's registered migrations (src/app-config/db/migrations, ≥1001) exactly like
 * the schema composes framework tables with AppTables (ADR-0012). Kysely runs the merged set
 * name-sorted, so framework tables exist before any app table references them. Add new framework
 * migrations here in order; never edit an applied one.
 *
 * ORDER INDEPENDENCE. A database that already ran app migrations applies a NEW framework migration
 * AFTER them (../migrate.ts runs unordered for exactly that), while a fresh database runs it before
 * them. So a framework migration must have the same effect in either position. It names the objects it
 * touches, and never sweeps the catalog (`GRANT … ON ALL TABLES`, `ALTER DEFAULT PRIVILEGES`), which
 * would reach app tables on one path and not the other. The conformance suite's `migration-order` check
 * (../../testing/conformance/db.ts) compares the two schemas, and holds every app to its side of the numbering:
 * ≥1001, colliding with no framework name.
 */
export const frameworkMigrations: Record<string, Migration> = {
    '0001_tenants': m0001,
    '0003_organizations': m0003,
    '0004_jobs': m0004,
    '0005_service_keys': m0005,
    '0008_audit_events': m0008,
    '0009_job_schedules': m0009,
    '0010_webhooks': m0010,
    '0011_notifications': m0011,
    '0012_inbound_email': m0012,
    '0013_agreements': m0013,
    '0014_audit_credential': m0014,
    '0015_app_user_grant': m0015,
    '0016_audit_detail': m0016,
    '0017_job_requester': m0017,
    '0018_organizations_write': m0018,
    '0019_job_attempts': m0019,
    '0020_job_runner_ref': m0020,
    '0021_schedule_failures': m0021,
    '0023_personal_data': m0023,
    '0024_erase_held_notices': m0024,
    '0025_erasure_account_outcome': m0025,
    '0026_org_provider_binding': m0026,
    '0027_org_time_zone': m0027,
    '0028_people_directory': m0028,
    '0029_audit_events_org_at_id_index': m0029,
    '0030_personal_data_replay_wait': m0030,
    '0031_service_key_no_audience': m0031,
    '0032_inbound_email_redelivery': m0032,
    '0033_organizations_update_slug': m0033,
    '0034_personal_data_replay_progress': m0034,
    '0035_webhook_replay_claims': m0035,
    '0036_second_factor_sweep': m0036,
    '0037_drop_second_factor_sweep': m0037,
    '0038_audit_retention': m0038,
    '0039_personal_tokens': m0039,
    '0040_cli_login_codes': m0040,
    '0041_audit_sign_ins': m0041,
    '0043_device_logins': m0043,
    '0044_personal_token_hardening': m0044,
    '0045_login_sweep': m0045,
    '0046_personal_token_cap_and_app_revoke': m0046,
}

export const migrations: Record<string, Migration> = { ...frameworkMigrations, ...appMigrations }
