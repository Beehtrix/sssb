import type { AppPersonalData } from '@sssb/kit/core/personal-data'

/**
 * The APP's PERSONAL-DATA INVENTORY (the seam side of @sssb/kit/core/personal-data; SSSB's guide, topic `personal-data`): every table the app's
 * migrations create, and what erasing a person does to each. Required: the framework erases a person from its own
 * tables and from exactly what this lists, so a table it leaves out keeps them, and the conformance suite fails a table
 * the migrations create that is in none of `tables`, `noPersonalData` and `covers`.
 *
 * - `tables`: each table that names a person, by id (`'id'`) or address (`'email'`), and what becomes of a matching row:
 *   `rows: 'keep'` replaces the columns `erase` names (`'pseudonym'`, the evidence pseudonym the erasure request keeps,
 *   for records kept as evidence; `'unlinked'`, a token nothing finds again; `'blank'`; `'null'`), `rows: 'delete'` deletes the row. A
 *   table that refuses `app_user` the UPDATE or DELETE it needs gets an eraser from its migration
 *   (`createPersonEraser`, `@sssb/kit/db/person-eraser`) and says `eraser: 'generated'`. `export` names the columns a
 *   person's copy of their data holds, explicitly, so no secret is exported by accident.
 * - `noPersonalData`: each table that names nobody.
 * - `covers`: each table the `erase` hook takes care of itself (rows tied to stored files, say).
 * - `policy`: a person erases themselves at once, after a hold of 14 days in which they can cancel. Nobody is told during
 *   the hold (`notifyDuringHold: 'none'`): this app has no operator screen, so a notice would leave the operators nothing
 *   to act with. An app for work accounts would rather have a person's click wait for an operator
 *   (`selfErase: 'request'`): it then adds an operator route that approves (`approveRequest` from
 *   `@sssb/kit/server-lib/personal-data`), and may tell the operators.
 *
 * Import types only here: `@sssb/kit/core/abilities` reads the policy, and the static demo bundles it. A hook reaches
 * the database and storage through the context it is handed.
 */
export const personalData: AppPersonalData = {
    policy: { selfErase: 'immediate', holdDays: 14, notifyDuringHold: 'none', selfExport: true },
    tables: [
        {
            table: 'items',
            match: { created_by_user_id: 'id' },
            erase: { created_by_user_id: 'unlinked' },
            rows: 'keep',
            export: { section: 'items', columns: ['id', 'org_id', 'title', 'created_at'] },
        },
    ],
    noPersonalData: [],
    covers: [],
}
