import type * as cdk from 'aws-cdk-lib'
import { Construct } from 'constructs'

/**
 * The database an app's slug names: the slug with each dash as an underscore, since Aurora PostgreSQL's database
 * name may hold only letters, digits and underscores (`acme-corp` → `acme_corp`; `showcase` stays `showcase`). Throws
 * for a string that is not a slug, one over 63 characters, or one whose name the engine reserves (`user`, `select`,
 * `rdsadmin`, …). An adopter's own infra that does not use `SssbApp` names its database with this too.
 */
export declare function databaseNameFor(slug: string): string

/** How the app reaches Postgres: the app's `params.database.transport` (ADR-0002, addendum 2026-11-16). */
export type DatabaseTransport = 'pg' | 'data-api'

/**
 * Which of SSSB's optional ports the app uses: the app's `params.ports`. The construct sets each one given as the
 * server's switch (`LLM_PROVIDER`, `EMAIL_PROVIDER`, `INBOUND_EMAIL_PROVIDER`, `JOBS_RUNNER`, `STORAGE_PROVIDER`); a
 * port left out keeps the framework's default (the first choice of each). `none` makes the port absent: its settings
 * are not required, and a call through it fails naming the switch. `jobs: 'in-process'` runs each job's handler in the
 * server, with no CodeBuild project. `storage: 's3'` (or left out) builds the storage bucket; `'s3-compatible'` (Cloudflare R2,
 * MinIO, Backblaze B2) and `'none'` build none and grant no S3 access: the deployment sets the compatible store's
 * `STORAGE_*` settings on the server itself (`app.server`).
 */
export interface OptionalPorts {
    readonly llm?: 'anthropic' | 'none'
    readonly email?: 'mailgun' | 'none'
    readonly inboundEmail?: 'mailgun' | 'none'
    readonly jobs?: 'codebuild' | 'in-process' | 'none'
    readonly storage?: 's3' | 's3-compatible' | 'none'
}

/**
 * How the auth adapter places a signed-in person: the app's `params.auth`, two choices. The construct sets
 * `AUTH_TENANCY`, `AUTH_ORG_SOURCE` and the settings each choice reads; left out, the framework takes multi tenancy
 * with the `tenantSlug` metadata key, and the identity provider's organizations.
 * - `tenancy: 'single'` fixes the tenant at `tenantSlug` and changes nothing else.
 * - `orgSource: 'fixed'`, which needs `tenancy: 'single'`, is for an app that uses the identity provider without its
 *   organizations: every user it signs in is placed in `homeOrgSlug` with `defaultRole` (`'none'` when left out, which grants nothing a membership would;
 *   or `'restricted'`). On a provider instance shared with another product, its users all sign in.
 * - `accountErasure` (ADR-0016): what erasing a person does to their identity-provider account. `'keep'` (the default)
 *   leaves it and removes only this app's footprint; `'delete'` deletes it (unless it also belongs to an org outside
 *   the tenant's, or, under `orgSource: 'fixed'`, its tenant claim does not name the tenant), for an app that owns its
 *   instance. Never `'delete'` on an instance shared with another product.
 * - `peopleDirectory` (safeinsights/sssb#474): what fills the people directory. `'sign-in'` (the default) records each
 *   person from their own session as they use the app (under `orgSource: 'fixed'`, only those the app's
 *   `peopleDirectoryRecords` rule admits); `'off'` records nothing.
 * - `personalTokens` (safeinsights/sssb#1075): the cap on a person's live personal API tokens in a team, and what a mint
 *   at it does; checked here, read by the server from the app's identity seam.
 */
export type AuthTenancyParams = (
    | { readonly tenancy?: 'multi'; readonly orgSource?: 'provider' }
    | { readonly tenancy: 'single'; readonly tenantSlug: string; readonly orgSource?: 'provider' }
    | {
          readonly tenancy: 'single'
          readonly tenantSlug: string
          readonly orgSource: 'fixed'
          readonly homeOrgSlug: string
          readonly defaultRole?: 'none' | 'restricted'
      }
) & {
    readonly tenantMetadataKey?: string
    readonly accountErasure?: 'keep' | 'delete'
    readonly peopleDirectory?: 'sign-in' | 'off'
    /**
     * The cap on a person's live personal API tokens in one team (safeinsights/sssb#1075): `maxLivePerPerson`, a whole
     * number from 1 to the framework's own 25 (left out, 25), and what a mint at it does, `onCap`: `'refuse'` (the
     * default) or `'revoke-least-recently-used'`. Checked at synth; it sets nothing in the environment, since the
     * server reads it from the app's identity seam (`personalTokens`).
     */
    readonly personalTokens?: {
        readonly maxLivePerPerson?: number | undefined
        readonly onCap?: 'refuse' | 'revoke-least-recently-used' | undefined
    }
    /**
     * Whether a session must have passed a second factor (safeinsights/sssb#421): `'off'` (the default), `'all'`, or
     * `some`, when any scope matches any of the person's teams: `orgs` (slugs), `roles` (the person's role in a
     * team), `people: true` (the app's own rule, `secondFactorRequiredFor` on its abilities seam). Under
     * `orgSource: 'fixed'` only `people`.
     */
    readonly secondFactor?:
        | 'off'
        | 'all'
        | {
              readonly some: {
                  readonly orgs?: readonly string[]
                  readonly roles?: readonly ('admin' | 'staff' | 'member' | 'guest' | 'restricted' | 'none')[]
                  readonly people?: true
              }
          }
}

/**
 * The deployment's theme, the app's `params.ui.theme`, which the app itself renders (`@sssb/kit`'s `getTenantTheme`):
 * the construct sets nothing from it, and fails synth on a token or choice the app would throw on.
 */
export interface ThemeTokensParams {
    readonly primaryColor?:
        | 'dark'
        | 'gray'
        | 'red'
        | 'pink'
        | 'grape'
        | 'violet'
        | 'indigo'
        | 'blue'
        | 'cyan'
        | 'teal'
        | 'green'
        | 'lime'
        | 'yellow'
        | 'orange'
    readonly radius?: 'xs' | 'sm' | 'md' | 'lg' | 'xl'
}

/** The scheduled tick: what runs the app's scheduled work (its cron route) in the deployment. */
export interface ScheduledTickProps {
    /**
     * The secret the server's `WEBHOOK_SECRET` holds, a plain string, which the tick sends to the cron route. The
     * construct never puts its value in an environment: the tick's function reads it on each run.
     */
    readonly webhookSecret: cdk.aws_secretsmanager.ISecret
    /** How often the tick runs, in whole minutes: 5 minutes when left out (with no `schedule`). */
    readonly every?: cdk.Duration
    /**
     * When the tick runs, in place of `every`: an EventBridge schedule, a rate (`Schedule.rate`) or a cron
     * (`Schedule.cron({ hour: '3', minute: '0' })`, a time of day in UTC). Not with `every`.
     */
    readonly schedule?: cdk.aws_events.Schedule
    /**
     * How many times Lambda retries a failed tick, 0 (the default) to 2, a minute and then two minutes after the
     * failure. Only with a cron `schedule`: a tick that runs once a day loses the day's work when it fails, where a
     * rate's next tick covers a failed one and a retry would overlap it. They apply to every rule's ticks, so not with
     * an extra schedule on a rate either.
     */
    readonly retries?: 0 | 1 | 2
    /**
     * More rules that run the same tick on schedules of their own: a follow-up tick a few minutes after a long daily
     * job, so the work that job's tick ran out of time for (the personal-data windows, safeinsights/sssb#475, #486)
     * runs soon. A tick from one rule can overlap one from another, and two at once both run every drain
     * (safeinsights/sssb#922): space them further apart than a tick runs.
     */
    readonly extraSchedules?: readonly cdk.aws_events.Schedule[]
}

export interface SssbAppProps {
    /**
     * The app's directory: the one whose `package.json` depends on `@sssb/kit` and whose `src/app-config` is
     * its seam. An app's `infra/app.ts` passes its parent. The construct resolves the framework from here and
     * never from its own location (ADR-0014, rule 4).
     */
    readonly appDir: string
    /**
     * The app's slug (`config/app.ts`'s `APP_SLUG`): the budget's prefix, and the database's name with each dash as an
     * underscore (`databaseNameFor`).
     */
    readonly slug: string
    /**
     * The app's deployment params (`config/params.ts`); the construct reads `database.transport`, `ports`, `auth`,
     * `ui`, `audit` and `server`.
     */
    readonly params: {
        readonly database: { readonly transport: DatabaseTransport }
        readonly ports?: OptionalPorts
        readonly auth?: AuthTenancyParams
        /**
         * Display settings. `timeZone`: the deployment's display time zone, an IANA name such as `America/Chicago`
         * (safeinsights/sssb#454), set as `DISPLAY_TIME_ZONE`; left undefined, times render as they did before.
         * `theme`: the theme tokens, checked and not set (safeinsights/sssb#456).
         */
        readonly ui?: { readonly timeZone?: string | undefined; readonly theme?: ThemeTokensParams }
        /**
         * The audit trail. `retentionDays`: how long it is kept, a whole number of days from 30 to 36,500
         * (safeinsights/sssb#982), set as `AUDIT_RETENTION_DAYS`, after which the scheduled tick deletes a row; left
         * undefined, the trail is kept forever.
         */
        readonly audit?: { readonly retentionDays?: number | undefined }
        /**
         * The server. `timeoutSeconds`: its function's timeout, a whole number of seconds from 30 to 180, 30 when left
         * out (safeinsights/sssb#951). Set as `SERVER_TIMEOUT_SECONDS`, from which `@sssb/kit` derives the scheduled
         * tick's windows: every one but the sweep's moves later by as much as the limit exceeds 30 seconds, so a job
         * that a schedule or a retry runs inline under the in-process runner leaves the drains after it their time. The
         * tick's function's timeout follows (two of the server's invocations and the wait between them). Requests
         * through the distribution still get CloudFront's 30 seconds to answer: the longer limit is for the tick, which
         * invokes the server directly. Work longer than the limit allows belongs on the CodeBuild jobs runner.
         */
        readonly server?: { readonly timeoutSeconds?: number | undefined }
    }
    /** The deployment's name, as the app's own policy spells it (`Staging`, `Production`). */
    readonly environment: string
    /** A production deployment: the database keeps a warm writer and the data stores are retained. */
    readonly production: boolean
    /**
     * Send `Strict-Transport-Security` with `includeSubDomains` (default false). It binds every subdomain of the host
     * the app is served on to HTTPS for the header's year, so set it only when all of them serve HTTPS. It needs a
     * custom response headers policy, one of the account's 20, where the default is AWS's managed
     * SecurityHeadersPolicy, which takes none. Not allowed beside `responseHeadersPolicy`, which sets its own.
     */
    readonly hstsIncludeSubdomains?: boolean
    /**
     * A response headers policy of your own, on the three behaviors this construct builds in place of SSSB's (AWS's
     * managed SecurityHeadersPolicy). It replaces all of it: HSTS, nosniff, the referrer policy and frame options come
     * from your policy or not at all. A behavior you add to the distribution yourself gets no policy unless you give
     * it one: the construct exposes the policy in use as `responseHeadersPolicy`.
     */
    readonly responseHeadersPolicy?: cdk.interfaces.aws_cloudfront.IResponseHeadersPolicyRef
    /**
     * Let a machine caller send its service token as `Authorization: Bearer` through the distribution (default false).
     * CloudFront replaces that header with its own signature on the way to the server, so such a token never arrives;
     * with this on, the viewer-request function copies it first into `x-sssb-service-token`, the header the kit reads.
     * For a counterparty whose system you cannot change: a new one sends `x-sssb-service-token` itself. It grants
     * nothing, since any caller may send that header.
     */
    readonly serviceTokenFromBearer?: boolean
    /**
     * Run the app's scheduled work: an EventBridge rule that POSTs the app's cron route with the webhook secret, by
     * invoking the server directly. Left out, nothing in the deployment ticks it.
     */
    readonly scheduledTick?: ScheduledTickProps
    /**
     * Where the construct's alarms and its budget alert (safeinsights/sssb#348): a topic of your own, or email addresses,
     * for which the construct makes a topic with one subscription each (each address confirms it by email). Left out,
     * the alarms and the budget alert nobody. Every alarm gets it: the server's errors and throttles, the tick's errors,
     * and one per warning line of the kit's an operator acts on (`@sssb/kit/core/log-terms`). With a topic, the budget
     * publishes to it, and the construct leaves the topic's policy as it is: let `budgets.amazonaws.com` publish in it
     * (a topic policy you add replaces SNS's default, so let `cloudwatch.amazonaws.com` publish there too, or no alarm
     * reaches the topic). With addresses, at most 10 (AWS Budgets' limit), the budget mails them directly.
     */
    readonly alerts?: { readonly topic: cdk.aws_sns.ITopic } | { readonly emails: readonly string[] }
    /**
     * How long the server's, the migrator's and the tick's logs are kept: one of `aws_logs.RetentionDays`, three months
     * when left out. The construct makes a log group for each function; the groups Lambda made before (`/aws/lambda/<name>`)
     * are no longer written to, and are left, with their retention, for you to delete.
     */
    readonly logRetention?: cdk.aws_logs.RetentionDays
    /**
     * The distribution's own domain names, and the ACM certificate (from us-east-1, CloudFront's region for it) that
     * covers them. Viewers then must speak TLS 1.2 or later (`TLSv1.2_2021`), by SNI. Left out, the app is served on the
     * distribution's `*.cloudfront.net` name with CloudFront's certificate, whose minimum stays TLSv1. The DNS records
     * that point the names at `distribution.distributionDomainName` are yours, as is `PUBLIC_ORIGIN`.
     */
    readonly domain?: {
        readonly names: readonly string[]
        readonly certificate: cdk.aws_certificatemanager.ICertificate
    }
    /**
     * A WAF web ACL of your own on the distribution: the ARN of a WAFv2 web ACL of CloudFront scope (made in
     * us-east-1). The construct makes none.
     */
    readonly webAclArn?: string
    /**
     * The server's code, shipped by the stack, in place of the placeholder the deploy pipeline replaces with
     * `update-function-code` (ADR-0001, addendum 2026-12-18). `code` is the standalone server's bundle with its `run.sh`
     * (`aws_lambda.Code.fromAsset(dir)`, say); `staticAssets` are sources copied into the assets bucket at their own
     * keys (a directory holding `_next/static/...`), never pruned. With it, never ship the code another way too: the
     * stack's next deploy puts its own code back. Left out, the placeholder, as before.
     */
    readonly serverCode?: {
        readonly code: cdk.aws_lambda.Code
        readonly staticAssets?: readonly cdk.aws_s3_deployment.ISource[]
    }
}

/**
 * An SSSB app's deployment: the Next standalone server on Lambda behind the Web Adapter and CloudFront, the
 * framework's migrator bundled with the app's own migrations, and Aurora PostgreSQL Serverless v2, in one of
 * two network shapes. Composed inside the adopter's own stack. Its Lambda@Edge function (the request body's hash)
 * lives in us-east-1: an environment-agnostic stack deploys there only; give the stack an explicit region to deploy
 * elsewhere, and the function gets a us-east-1 stack of its own. `cdk synth` fails unless, among other checks
 * (`sssb-app.js` lists them all), the app's `@sssb/kit` is this construct's version, the server's final
 * environment is fail-closed, and the migrator deploys the bundle this synth staged, carrying the app's
 * migrations.
 */
export declare class SssbApp extends Construct {
    constructor(scope: Construct, id: string, props: SssbAppProps)
    readonly vpc: cdk.aws_ec2.Vpc
    readonly cluster: cdk.aws_rds.DatabaseCluster
    readonly server: cdk.aws_lambda.Function
    readonly functionUrl: cdk.aws_lambda.FunctionUrl
    readonly migrator: cdk.aws_lambda_nodejs.NodejsFunction
    readonly distribution: cdk.aws_cloudfront.Distribution
    /**
     * The viewer-request CloudFront Function that gives the server the host the viewer asked for
     * (`x-forwarded-host`, `x-forwarded-port`) and the address they connect from (`x-sssb-viewer-address`),
     * overwriting what the viewer sent. The server is told to believe them (`SSSB_EDGE=cloudfront`, read by
     * `@sssb/kit`'s `publicOrigin` and `clientAddress`), so associate it with every behavior of your own that reaches
     * the server: synth fails a behavior, of any distribution in this stack, that reaches it without the function.
     */
    readonly forwardedHost: cdk.aws_cloudfront.Function
    /**
     * The response headers policy on the three behaviors this construct builds: AWS's managed SecurityHeadersPolicy,
     * the one `hstsIncludeSubdomains` builds, or the one passed as `responseHeadersPolicy`. Give it to any behavior
     * you add.
     */
    readonly responseHeadersPolicy: cdk.interfaces.aws_cloudfront.IResponseHeadersPolicyRef
    readonly assetsBucket: cdk.aws_s3.Bucket
    /** The app's object storage, the `storage` port's bucket: none unless `params.ports.storage` is `s3` or left out. */
    readonly storageBucket: cdk.aws_s3.Bucket | undefined
    /**
     * The secret holding the erasure log's HMAC key, which the server reads through `ERASURE_LOG_KEY_SECRET_ARN`: none
     * when `params.ports.storage` is `none`. A generated plain string, never rotated, and kept with the database's
     * removal policy: a lost or rotated key makes every earlier erasure log entry unmatchable, so a restore could bring
     * erased people back. Not given to the Migrator.
     */
    readonly erasureLogKey: cdk.aws_secretsmanager.ISecret | undefined
    readonly databaseTransport: DatabaseTransport
    /** The scheduled tick's function, when `scheduledTick` is given. */
    readonly scheduledTick: cdk.aws_lambda.Function | undefined
    /** The topic the alarms and the budget alert: `alerts`' own, or the one made for its addresses. */
    readonly alertTopic: cdk.aws_sns.ITopic | undefined
    /**
     * Every alarm the construct makes, by construct id: `ServerErrorsAlarm`, `ServerThrottlesAlarm`,
     * `ScheduledTickErrorsAlarm` (with `scheduledTick`), and one per warning line of the kit's: `ErasureStuckAlarm`,
     * `PersonalDataOverdueAlarm`, `TickDatabaseUnavailableAlarm` and `InboundOutcomeLostAlarm` (where the app takes inbound
     * email). Add an action of your own to any of them here.
     */
    readonly alarms: Readonly<Record<string, cdk.aws_cloudwatch.Alarm>>
    /** The log groups the construct made for its functions, with `logRetention`. */
    readonly logGroups: {
        readonly server: cdk.aws_logs.ILogGroup
        readonly migrator: cdk.aws_logs.ILogGroup
        readonly scheduledTick?: cdk.aws_logs.ILogGroup
    }
}
