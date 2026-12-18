import type { AppContext } from './app-context'
import type { AppTables } from '@sssb/app-config/db/schema'
import type { PersonEraseAction, PersonMatch } from '../db/person-eraser'
import type { DbPort } from '../ports/db'
import type { StoragePort } from '../ports/storage'

/**
 * The personal-data inventory's contract (safeinsights/sssb#101, ADR-0016): what an app declares in its required seam
 * module `@sssb/app-config/personal-data`, and what the framework's erasure and export read from it. PURE
 * TypeScript: every import here is a type.
 *
 * One inventory drives both erasure and export, so the two can never drift apart, and it is required: a missing
 * inventory would give an erasure that looks complete and is not. An app with no personal data of its own writes
 * `{ policy, tables: [], noPersonalData: [...], covers: [] }`.
 */

export type { PersonEraseAction, PersonMatch }

/**
 * Who may start an erasure of themselves. `immediate`: the person's own request is approved as it is made, and the
 * hold starts. `request`: it waits for one of the tenant's operators to approve it. `none`: a person cannot ask; only an
 * operator can start one.
 */
export type SelfErasePolicy = 'immediate' | 'request' | 'none'

/** Who is told while an erasure is held: each of the person's team admins and the operators, the operators only, or nobody. */
export type HoldNotifyPolicy = 'team-admins' | 'operators' | 'none'

/** The app's policy. Every field is required, with no default: the right answer depends on the app. */
export interface PersonalDataPolicy {
    readonly selfErase: SelfErasePolicy
    /**
     * Whole days between approval and the first erasing step; 0 allowed. During it the person can cancel a request they
     * started themselves (an operator's is the operators' to cancel).
     */
    readonly holdDays: number
    readonly notifyDuringHold: HoldNotifyPolicy
    /** Whether a person may ask for a copy of their own data. */
    readonly selfExport: boolean
}

/** A column of one of the app's tables. */
export type ColumnOf<Tables, T extends keyof Tables> = keyof Tables[T] & string

/**
 * What a table contributes to a person's copy of their data. Required: a table that names a person goes into their
 * copy. `section` names the section (`sections/<section>.json` in the copy, `^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$`), labelled
 * from the app's catalog (`personalDataSections.<section>.title` and `.description`); entries, and the export hook's
 * sections, that name one section are merged into it. `columns` is an explicit list, so a secret, a token's hash or a
 * sealed value is never exported by accident: never list one.
 */
export type PersonalDataExportPart<Column extends string = string> = {
    readonly section: string
    readonly columns: readonly Column[]
}

/**
 * One app table that names a person. `match`, `erase` and `rows` have the shape of `PersonEraserSpec`
 * (`@sssb/kit/db/person-eraser`). `eraser: 'generated'` says the table is append-only and its migration generated an
 * eraser with `createPersonEraser` from the same spec: the framework then calls that function rather than writing the
 * table as `app_user`.
 */
export type PersonalDataTableEntry<Tables = AppTables> = {
    [T in keyof Tables & string]:
        | {
              readonly table: T
              readonly match: Readonly<Partial<Record<ColumnOf<Tables, T>, PersonMatch>>>
              readonly erase: Readonly<Partial<Record<ColumnOf<Tables, T>, PersonEraseAction>>>
              readonly rows: 'keep'
              readonly eraser?: 'generated'
              readonly export: PersonalDataExportPart<ColumnOf<Tables, T>>
          }
        | {
              readonly table: T
              readonly match: Readonly<Partial<Record<ColumnOf<Tables, T>, PersonMatch>>>
              readonly erase?: undefined
              readonly rows: 'delete'
              readonly eraser?: 'generated'
              readonly export: PersonalDataExportPart<ColumnOf<Tables, T>>
          }
}[keyof Tables & string]

/** The person an erasure is about, as a hook sees them. Addresses are lower-case. */
export interface PersonalDataSubject {
    readonly tenantId: string
    readonly tenantSlug: string
    readonly requestId: string
    readonly userId: string
    readonly emails: readonly string[]
    /** The findable evidence pseudonym (`erased:<uuid>`) this request writes. */
    readonly pseudonym: string
    /** The unlinked token (`erased:<uuid>`) this request writes; nothing finds it again. */
    readonly unlinked: string
}

/**
 * What a hook is given. `db` is the framework's db port: a hook writes inside `db.withTenant(subject.tenantId, …)`.
 * `storage` is the app's storage port, `null` when the app declares storage `none`. Both arrive here rather than by
 * import because the seam module is read by `@sssb/kit/core/abilities` (the policy), which the static demo bundles: the
 * module must load in a browser, so it imports types only and reaches the server's ports through this context.
 */
export interface PersonalDataHookContext {
    readonly subject: PersonalDataSubject
    readonly db: DbPort
    readonly storage: StoragePort | null
    /**
     * What the app's server-only seam (`src/app-config/server.ts`) exports as `appContext`: its own ports, or an
     * outside tool's client, for a hook to reach without importing them, which this module, bundled for the browser
     * too, may not do even with `import()` (safeinsights/sssb#885). SSSB's runner sets it whenever the seam exports
     * one; absent otherwise, and in a test that builds a context itself.
     */
    readonly app?: AppContext
    /** The request's run time. */
    readonly now: Date
    /**
     * Which pass of the erasure this is: `first` (every run before the request is `settling`: the precheck, and the
     * erase hook of the first pass and of its retries), or `settle`, the pass 15 minutes after it that ends the erasure. A hook that answers `pending` on the settle pass
     * holds the erasure open until it can finish (something it waits for may still land in that time).
     */
    readonly pass: 'first' | 'settle'
}

/** `precheck`'s answer: go on, or not yet, with a short code (`^[a-z0-9._-]{1,64}$`) that is recorded on the request. */
export type PersonalDataPrecheck = { readonly ok: true } | { readonly ok: false; readonly reason: string }

/** The erase hook's answer: its part is done, or it is not finished yet and the request is resumed later. */
export type PersonalDataHookOutcome = 'done' | 'pending'

/**
 * A file the export hook adds to a person's copy, stored at `files/<path>`. The path is relative: no `..`, `.` or empty
 * segment, no leading `/`, no backslash or control character, and each path once, ignoring case.
 */
export interface PersonalDataExportFile {
    readonly path: string
    readonly contentType: string
    readonly body: Uint8Array
}

/**
 * What the export hook adds to a person's copy: rows by section name (merged with the inventory's sections of that name;
 * a row with an `org_id` naming one of the tenant's teams is filed under that team), and files. Plain JSON values in the
 * rows (an instant as a `Date` or an ISO string; bytes become base64). Never a secret, a token's hash or a sealed value.
 */
export interface PersonalDataExportContribution {
    readonly sections?: Readonly<Record<string, readonly Readonly<Record<string, unknown>>[]>>
    readonly files?: readonly PersonalDataExportFile[]
}

/** The app's personal-data inventory: the seam module's `personalData` export. */
export interface AppPersonalData<Tables = AppTables> {
    readonly policy: PersonalDataPolicy
    /** Every app table that names a person, and what erasure does to it. */
    readonly tables: readonly PersonalDataTableEntry<Tables>[]
    /** Every app table that holds no personal data. */
    readonly noPersonalData: readonly (keyof Tables & string)[]
    /** Every app table whose personal data the `erase` hook takes care of (rows tied to storage objects, say). */
    readonly covers: readonly (keyof Tables & string)[]
    /**
     * Runs first, before anything is erased: on the run that starts the erasure, and on each run of a blocked one.
     * `{ ok: false, reason }` blocks the request (`blocked`) until a later run's precheck passes. Once erasing has
     * begun it is not asked again (a run that failed after it, and the settle pass, go on without it). Must not write.
     */
    readonly precheck?: (context: PersonalDataHookContext) => Promise<PersonalDataPrecheck>
    /**
     * The app's own part (storage objects, outside tools, what `covers` names). Idempotent: every run calls it again,
     * the settle pass too. `pending` leaves the request where it is (running, or settling), to be resumed later.
     */
    readonly erase?: (context: PersonalDataHookContext) => Promise<PersonalDataHookOutcome>
    /**
     * The app's own part of a person's copy of their data (stored objects, say). Must not write. It is handed the
     * person's id and addresses; an export has no replacements, so `subject.pseudonym` and `subject.unlinked` are `''`,
     * and `pass` is `first`.
     */
    readonly export?: (context: PersonalDataHookContext) => Promise<PersonalDataExportContribution>
}

/**
 * Any app's inventory, its tables read by name: what the framework's own modules take. An app's `AppPersonalData`
 * (typed against its `AppTables`) is assignable to it, and it stays usable when the app has no tables at all, where
 * `AppPersonalData`'s entry type is `never` (`sssb remove-items` leaves such an app).
 */
export type AnyAppPersonalData = AppPersonalData<Readonly<Record<string, Readonly<Record<string, unknown>>>>>

/**
 * The page a person finds their copies on, for a locale (`/en/profile`): where the email that says a copy is ready links
 * to, never the stored object. The app serves its "your data" section there.
 */
export function personalDataPagePath(locale: string): string {
    return `/${locale}/profile`
}
