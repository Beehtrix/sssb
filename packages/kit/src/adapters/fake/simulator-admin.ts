import { AsyncLocalStorage } from 'node:async_hooks'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs'
import path from 'node:path'
import { presets } from '@sssb/app-config/presets'
import { isReservedWorldStartName, WORLD_START_NAME_PATTERN } from '../../core/presets'
import { ForbiddenError, NotFoundError } from '../../ports/errors'
import { writeFileAtomicSync, writeJsonAtomicSync } from './atomic-write'
import { dataDir } from './data-dir'
import { closeFakeDb } from './db'
import { assertSnapshotEngine } from './pglite-dialect'
import { forgetSightings } from '../people-directory'
import { forgetSignIns } from '../sign-in-audit'
import { ERASURE_LOG_KEY_FILE } from './erasure-log-key'
import { forgetDemoWorldUsage, WORLD_DIRS } from './world-budget'

/**
 * Snapshots: world reset + named snapshots (simulated-mode-only, NOT a port). Every fake adapter already
 * writes its state to a flat-file directory under `.data/` — auth (sessions' signing secret,
 * profile overrides, invites, the dynamic-person overlay), emails, caught LLM requests, analytics,
 * pglite, storage, and Simulator's own continuity state — so the simulated world's state IS the filesystem, and
 * "reset" / "save a snapshot" / "restore a snapshot" are directory operations, not application
 * logic: `rmSync`/`cpSync` over those directories. `.data/snapshots/<name>/` holds one directory copy
 * per snapshot; `.data/snapshots/` itself is never touched by reset because it isn't a LIVE_DIR.
 *
 * Concurrency: a module-level in-flight promise chain (`serialize` below) makes reset/save/restore
 * run one at a time, in call order — never interleaved with each other. An ordinary REQUEST
 * racing the copy window (e.g. a page-view beacon writing `analytics/events.jsonl` mid-`cpSync`)
 * is an accepted dev-tool hazard, not something this module guards against: Snapshots only exists in
 * simulated mode, gated 404 everywhere else, so the worst case is a demo/dev annoyance, never a
 * production concern.
 */

/** The world's live directories, whose one list ./world-budget.ts keeps, since the size bound counts them too. */
const LIVE_DIRS = WORLD_DIRS
const DEV_SECRET_FILE = 'dev-secret'
/** The files of `auth` that outlive a reset and a restore: the sessions' signing secret and the erasure log's key. */
const KEPT_AUTH_FILES = [DEV_SECRET_FILE, ERASURE_LOG_KEY_FILE]
/**
 * The files of `auth` that outlive a restore, and not a reset: the fake identity provider's erasure overlay (the
 * `erasure.json` ./auth.ts keeps, what erasures did to the accounts: deleted, or removed from their teams), its
 * pending invitations (`invites.json`, which an erasure's `revokeInvites` takes the person's out of), and its people's
 * second factors (`second-factor.json`, ./second-factor-store.ts: an authenticator's secret, the backup-code hashes, the
 * step last used and the lockout, which a deleted account's erasure drops, and beside them the backup codes the people
 * wrote down, `backup-code-notebook.json`, which the demo fill reads), and what team management did
 * (`team.json`, roles changed and members removed; `org-names.json`, teams renamed: safeinsights/sssb#123). A deployment's
 * identity provider is not in a database's backup, so a restore leaves it as it is, and the tick's replay rightly does
 * not take the provider's half of an erasure again (safeinsights/sssb#398). Like the erasure log beside it, a snapshot
 * neither saves them nor restores them. A reset is a new world, and wipes them. The fake's people (`people.json`) and
 * their profile edits still come back with a restore: a snapshot is the Simulator's checkpoint of a world, and the
 * overlay still applies to them: an account an erasure deleted stays out of every list (`deleted`), and one it kept
 * stays off the teams it was removed from (`leftOrgs`).
 */
const RESTORE_KEPT_AUTH_FILES = [
    'erasure.json',
    'invites.json',
    'second-factor.json',
    'backup-code-notebook.json',
    'team.json',
    'org-names.json',
]

/**
 * The erasure log, inside the fake store (`personal-data-log/` keys, ../../server-lib/erasure-log.ts). A deployment's
 * log is in object storage, which a database restore does not touch, so a snapshot neither saves it nor restores it:
 * a restore keeps the log as it is, and the tick's replay then erases again everyone the restored world brought back
 * (safeinsights/sssb#101). A reset is a new world, not a restore, so it wipes the log with the rest of the store.
 */
const ERASURE_LOG_DIR = 'personal-data-log'

function erasureLogPath(): string {
    return path.join(liveDirPath('storage'), ERASURE_LOG_DIR)
}

/** Whether `file` is `dir` or inside it. */
function within(dir: string, file: string): boolean {
    return file === dir || file.startsWith(dir + path.sep)
}

/** Whether a path copied from the live store is the erasure log or inside it. */
function inErasureLog(file: string): boolean {
    return within(erasureLogPath(), file)
}

/** Whether `file`, a path under a copy of the `auth` directory at `authDir`, is one a restore leaves as it is. */
function restoreKeptAuthFile(authDir: string, file: string): boolean {
    return RESTORE_KEPT_AUTH_FILES.some((name) => file === path.join(authDir, name))
}

function root(): string {
    return dataDir()
}

function liveDirPath(name: string): string {
    return path.join(root(), name)
}

function snapshotsRoot(): string {
    return dataDir('snapshots')
}

function snapshotPath(name: string): string {
    return path.join(snapshotsRoot(), name)
}

function assertValidSnapshotName(name: string): void {
    if (!WORLD_START_NAME_PATTERN.test(name)) throw new ForbiddenError(`invalid snapshot name: ${name}`)
}

/** A saved snapshot may not shadow `'reset'` or a registered demo preset: all three share the namespace a
 *  tour's `snapshot` resolves in (@sssb/kit/core/presets.ts `resolveWorldStart`), so a collision would make a
 *  tour start from a different world on the server than in the static demo. Checked on SAVE only —
 *  restoring or deleting a snapshot saved before a preset took its name must still work. */
function assertSavableSnapshotName(name: string): void {
    assertValidSnapshotName(name)
    if (isReservedWorldStartName(name, presets)) throw new ForbiddenError(`reserved snapshot name: ${name}`)
}

/**
 * Wipes every LIVE_DIR except the seed people's session-signing secret and the erasure log's key — read them into
 * memory before the wipe and re-write them after, so sessions signed for seed people survive a reset or restore, and so
 * does the key the erasure log is matched with. A session pointing at a wiped DYNAMIC person (Bob) simply fails to
 * resolve to a user on the next request (→ signin), which is the correct outcome, not a bug to route around. With
 * `restoring` (a restore), what a database restore does not touch is kept too: the fake provider's erasure overlay and
 * its invitations (RESTORE_KEPT_AUTH_FILES), and the erasure log, which is moved aside and put back.
 */
function wipeLiveDirsPreservingDevSecret(options: { restoring?: boolean } = {}): void {
    const keptNames = options.restoring === true ? [...KEPT_AUTH_FILES, ...RESTORE_KEPT_AUTH_FILES] : KEPT_AUTH_FILES
    const kept = keptNames.flatMap((name) => {
        const file = path.join(liveDirPath('auth'), name)
        return existsSync(file) ? [{ file, body: readFileSync(file, 'utf8') }] : []
    })
    const aside = path.join(root(), `.${ERASURE_LOG_DIR}-kept`)
    // A wipe that failed after setting the log aside left it there: it is the only copy of what it holds, so it goes
    // back first, merged with any entry written since (which stands: an entry is never replaced).
    if (existsSync(aside)) {
        mkdirSync(erasureLogPath(), { recursive: true })
        cpSync(aside, erasureLogPath(), { recursive: true, force: false })
    }
    rmSync(aside, { force: true, recursive: true })
    const keepLog = options.restoring === true && existsSync(erasureLogPath())
    if (keepLog) renameSync(erasureLogPath(), aside)

    for (const dir of LIVE_DIRS) {
        rmSync(liveDirPath(dir), { force: true, recursive: true })
    }

    if (kept.length > 0) mkdirSync(liveDirPath('auth'), { recursive: true })
    for (const { file, body } of kept) writeFileAtomicSync(file, body, { mode: 0o600 })
    if (keepLog) {
        mkdirSync(liveDirPath('storage'), { recursive: true })
        renameSync(aside, erasureLogPath())
    }
    // A hosted demo's size bound reads the world afresh: the one it last read is gone.
    forgetDemoWorldUsage()
}

// Serializes reset/save/restore against each other (see module doc comment above). `tail` itself
// is built to never reject (its own rejections are swallowed below), so one failed call never
// poisons the queue for the next caller; the ORIGINAL caller still sees their own rejection via
// `result`, which is a distinct promise from `tail`.
let tail: Promise<void> = Promise.resolve()

// Marks the async call chain of the turn that is running, so a rewrite requested from INSIDE it is
// recognised. Such a call would chain onto the very turn it is waiting in and deadlock the queue for
// good — every later reset, save and restore hanging until the server restarts. It is refused instead,
// loudly. Async-context storage rather than a module flag: an unrelated request arriving mid-turn is not
// re-entrant and must still simply queue.
const insideTurn = new AsyncLocalStorage<true>()

function serialize<T>(fn: () => Promise<T>): Promise<T> {
    if (insideTurn.getStore()) {
        return Promise.reject(
            new Error(
                'simulator-admin: a world reset/save/restore was requested from inside another (it would deadlock)',
            ),
        )
    }
    const result = tail.then(() => insideTurn.run(true, fn))
    tail = result.then(
        () => undefined,
        () => undefined,
    )
    return result
}

/** Wipes the simulated world back to the seed baseline: closes pglite first (nothing can touch
 *  `.data/pglite` while it's open), then clears every LIVE_DIR except the dev-secret. */
export async function resetWorld(): Promise<void> {
    return serialize(resetUnlocked)
}

async function resetUnlocked(): Promise<void> {
    await closeFakeDb()
    wipeLiveDirsPreservingDevSecret()
    // The directory's and the sign-ins' rows went with the world: what this process remembers writing must be written
    // again.
    forgetSightings()
    forgetSignIns()
}

/**
 * Resets the world and then runs `rebuild` INSIDE the same turn of the queue: nothing else that rewrites
 * the world (another reset, a save, a restore, another rebuild) can interleave between the wipe and the
 * last step. The demo-preset replay (@sssb/kit/server-lib/demo-presets.ts) is the caller — a preset is a reset
 * plus a script, and two browsers loading presets at once must each get a whole one. Ordinary requests
 * are not serialized, as for every operation here (see the module comment).
 */
export async function resetWorldThen<T>(rebuild: () => Promise<T>): Promise<T> {
    return serialize(async () => {
        await resetUnlocked()
        return rebuild()
    })
}

interface SnapshotMeta {
    at: string
}

/**
 * The most snapshots a world keeps. Each one copies every live directory (the database and the store included), so a
 * simulated server must not let a caller fill its disk by saving under new names: a dev server anyone on its network
 * reaches by its address, say (a hosted demo saves none at all: safeinsights/sssb#203). Overwriting a saved name is
 * always allowed.
 */
export const MAX_SNAPSHOTS = 20

/** A save under a new name while {@link MAX_SNAPSHOTS} are kept: delete one first. */
export class SnapshotLimitError extends Error {
    readonly limit = MAX_SNAPSHOTS
    constructor() {
        super(`a world keeps at most ${MAX_SNAPSHOTS} snapshots: delete one before saving another`)
        this.name = 'SnapshotLimitError'
    }
}

function readSnapshotMeta(name: string): SnapshotMeta | null {
    const file = path.join(snapshotPath(name), 'meta.json')
    return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as SnapshotMeta) : null
}

/** Lists saved snapshots, newest first. Reading the snapshots directory doesn't need to go through the
 *  reset/save/restore queue — it never mutates anything and a snapshot's own directory (once
 *  `saveSnapshot` has finished writing it) is never touched except by a later save of the same name
 *  or a restore's read. */
export function listSnapshots(): { name: string; at: string }[] {
    return savedSnapshotNames()
        .map((name) => ({ name, at: readSnapshotMeta(name)?.at ?? '' }))
        .sort((a, b) => (a.at < b.at ? 1 : -1))
}

function savedSnapshotNames(): string[] {
    return readdirSync(snapshotsRoot(), { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
}

/** Saves (or overwrites) a named snapshot: closes pglite, then copies every LIVE_DIR that
 *  currently exists into `.data/snapshots/<name>/`, plus a small `meta.json` recording when. A new name while
 *  {@link MAX_SNAPSHOTS} are kept throws {@link SnapshotLimitError}, counted inside the queue so two saves at once
 *  cannot both pass it. */
export async function saveSnapshot(name: string): Promise<void> {
    assertSavableSnapshotName(name)
    return serialize(async () => {
        const kept = savedSnapshotNames()
        if (!kept.includes(name) && kept.length >= MAX_SNAPSHOTS) throw new SnapshotLimitError()
        await closeFakeDb()
        const dest = snapshotPath(name)
        rmSync(dest, { force: true, recursive: true })
        mkdirSync(dest, { recursive: true })
        // The `turbopackIgnore` marks: these are the world's data directories at run time, never code, and a bundler
        // that traced them as dynamic file access would ship the whole project with the server (Next's standalone).
        for (const dir of LIVE_DIRS) {
            const src = liveDirPath(dir)
            if (existsSync(/*turbopackIgnore: true*/ src)) {
                // Never the erasure log, nor the fake provider's erasure overlay and invitations
                // (RESTORE_KEPT_AUTH_FILES): neither object storage nor the identity provider is part of a database's
                // backup.
                cpSync(src, path.join(/*turbopackIgnore: true*/ dest, dir), {
                    recursive: true,
                    filter: (file) => !inErasureLog(file) && !(dir === 'auth' && restoreKeptAuthFile(src, file)),
                })
            }
        }
        const meta: SnapshotMeta = { at: new Date().toISOString() }
        writeJsonAtomicSync(path.join(dest, 'meta.json'), meta)
    })
}

/** Deletes a named snapshot. Runs through the same queue as save/restore so a delete can never
 *  interleave with a restore reading the same directory. */
export async function deleteSnapshot(name: string): Promise<void> {
    assertValidSnapshotName(name)
    return serialize(async () => {
        const dir = snapshotPath(name)
        if (!existsSync(dir)) throw new NotFoundError(`unknown snapshot: ${name}`)
        rmSync(dir, { force: true, recursive: true })
    })
}

/** Restores a named snapshot: validates it exists, refuses one whose database the installed pglite cannot open
 *  (`assertSnapshotEngine`, ./pglite-dialect.ts), closes pglite, wipes LIVE_DIRS (preserving the
 *  dev-secret and the erasure log's key like reset does, and the erasure log itself and the fake provider's
 *  erasure overlay and invitations, which a restore of a database never touches), then copies each saved directory
 *  back. */
export async function restoreSnapshot(name: string): Promise<void> {
    assertValidSnapshotName(name)
    return serialize(async () => {
        const src = snapshotPath(name)
        if (!existsSync(src)) throw new NotFoundError(`unknown snapshot: ${name}`)
        // Before anything is wiped: a snapshot another PostgreSQL major wrote would leave no world that opens.
        await assertSnapshotEngine(path.join(/*turbopackIgnore: true*/ src, 'pglite'))

        await closeFakeDb()
        wipeLiveDirsPreservingDevSecret({ restoring: true })
        // The restored world holds the directory and the trail as they were: what this process remembers writing may not
        // be there.
        forgetSightings()
        forgetSignIns()
        for (const dir of LIVE_DIRS) {
            const dirSrc = path.join(/*turbopackIgnore: true*/ src, dir)
            if (existsSync(/*turbopackIgnore: true*/ dirSrc)) {
                // A snapshot saved before the erasure log, or the provider's overlay, was kept out of snapshots may still
                // hold one: the live one stands.
                cpSync(dirSrc, liveDirPath(dir), {
                    recursive: true,
                    filter: (file) =>
                        (dir !== 'storage' || !within(path.join(dirSrc, ERASURE_LOG_DIR), file)) &&
                        (dir !== 'auth' || !restoreKeptAuthFile(dirSrc, file)),
                })
            }
        }
        forgetDemoWorldUsage()
    })
}
