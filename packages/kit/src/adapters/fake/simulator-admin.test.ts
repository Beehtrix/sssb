import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { makeTestTmpDir } from '../../testing/tmp-dir'

// Point all fake-adapter state at a throwaway dir BEFORE importing the module (fake-adapters.test.ts /
// simulator.test.ts pattern). closeFakeDb() no-ops here since these tests never spin up pglite —
// resetWorld/saveSnapshot/restoreSnapshot only touch it if some earlier code in THIS process already did.
const tmp = makeTestTmpDir('app-simulator-admin-')
beforeAll(() => {
    process.env['APP_DATA_DIR'] = tmp
})
afterAll(() => {
    delete process.env['APP_DATA_DIR']
})

describe('simulator-admin snapshots', () => {
    test('save/restore round-trips an email file and an auth overlay file', async () => {
        const { dataDir } = await import('./data-dir')
        const { saveSnapshot, restoreSnapshot } = await import('./simulator-admin')

        const emailsDir = dataDir('emails')
        const authDir = dataDir('auth')
        writeFileSync(path.join(emailsDir, 'email-1.json'), JSON.stringify({ to: 'a@example.test' }))
        writeFileSync(path.join(authDir, 'profile-overrides.json'), JSON.stringify({ 'person-1': { name: 'A' } }))

        await saveSnapshot('checkpoint-a')

        // mutate the world after the snapshot was taken
        writeFileSync(path.join(emailsDir, 'email-2.json'), JSON.stringify({ to: 'b@example.test' }))
        writeFileSync(path.join(authDir, 'profile-overrides.json'), JSON.stringify({ 'person-1': { name: 'B' } }))

        await restoreSnapshot('checkpoint-a')

        expect(existsSync(path.join(emailsDir, 'email-1.json'))).toBe(true)
        expect(existsSync(path.join(emailsDir, 'email-2.json'))).toBe(false)
        expect(JSON.parse(readFileSync(path.join(authDir, 'profile-overrides.json'), 'utf8'))).toEqual({
            'person-1': { name: 'A' },
        })
    })

    test('listSnapshots reports saved snapshots with a timestamp, newest first', async () => {
        const { saveSnapshot, listSnapshots } = await import('./simulator-admin')

        await saveSnapshot('checkpoint-b')
        const snapshots = listSnapshots()

        const names = snapshots.map((s) => s.name)
        expect(names).toContain('checkpoint-a')
        expect(names).toContain('checkpoint-b')
        const checkpointB = snapshots.find((s) => s.name === 'checkpoint-b')!
        expect(checkpointB.at).toBeTruthy()
        // newest (checkpoint-b, saved after checkpoint-a above) sorts first
        expect(snapshots[0]!.name).toBe('checkpoint-b')
    })

    test('reset preserves the dev-secret but removes dynamic people and mail', async () => {
        const { dataDir } = await import('./data-dir')
        const { resetWorld } = await import('./simulator-admin')

        const authDir = dataDir('auth')
        const emailsDir = dataDir('emails')
        writeFileSync(path.join(authDir, 'dev-secret'), 'stable-secret-value', { mode: 0o600 })
        writeFileSync(path.join(authDir, 'people.json'), JSON.stringify([{ id: 'person-bob' }]))
        writeFileSync(path.join(emailsDir, 'leftover.json'), JSON.stringify({ to: 'x@example.test' }))

        await resetWorld()

        expect(readFileSync(path.join(authDir, 'dev-secret'), 'utf8')).toBe('stable-secret-value')
        expect(existsSync(path.join(authDir, 'people.json'))).toBe(false)
        expect(existsSync(path.join(emailsDir, 'leftover.json'))).toBe(false)
    })

    test('reset clears per-actor holds, and a snapshot saves and restores them', async () => {
        const { readActorHolds, setActorHold } = await import('./simulator')
        const { resetWorld, saveSnapshot, restoreSnapshot } = await import('./simulator-admin')

        setActorHold('fixture-tug', true)
        await saveSnapshot('holds-checkpoint')
        setActorHold('fixture-tug', false)
        setActorHold('fixture-barge', true)

        await restoreSnapshot('holds-checkpoint')
        expect(readActorHolds()).toEqual({ 'fixture-tug': true })

        await resetWorld()
        expect(readActorHolds()).toEqual({})
    })

    test("reset clears the fake LLM's request catch, as it clears the mailbox", async () => {
        const { dataDir } = await import('./data-dir')
        const { resetWorld } = await import('./simulator-admin')
        const { fakeLlm, listCaughtLlmRequests } = await import('./llm')

        await fakeLlm.complete({ purpose: 'fixture-echo', messages: [{ role: 'user', content: 'before reset' }] })
        expect(listCaughtLlmRequests()).toHaveLength(1)

        await resetWorld()

        expect(readdirSync(dataDir('llm-requests'))).toEqual([])
        expect(listCaughtLlmRequests()).toEqual([])
    })

    test('a snapshot carries the caught LLM requests it was taken with', async () => {
        const { saveSnapshot, restoreSnapshot } = await import('./simulator-admin')
        const { fakeLlm, listCaughtLlmRequests, clearCaughtLlmRequests } = await import('./llm')

        clearCaughtLlmRequests()
        await fakeLlm.complete({ purpose: 'fixture-echo', messages: [{ role: 'user', content: 'kept' }] })
        await saveSnapshot('with-llm-catch')
        await fakeLlm.complete({ purpose: 'fixture-echo', messages: [{ role: 'user', content: 'after' }] })

        await restoreSnapshot('with-llm-catch')

        expect(listCaughtLlmRequests().map((c) => c.messages[0]!.content)).toEqual(['kept'])
    })

    test('snapshot name validation rejects path traversal and uppercase', async () => {
        const { saveSnapshot, restoreSnapshot } = await import('./simulator-admin')

        await expect(saveSnapshot('../evil')).rejects.toThrow()
        await expect(saveSnapshot('UPPER')).rejects.toThrow()
        await expect(restoreSnapshot('../evil')).rejects.toThrow()
        await expect(restoreSnapshot('UPPER')).rejects.toThrow()
    })

    test('restoring an unknown (but validly named) snapshot throws', async () => {
        const { restoreSnapshot } = await import('./simulator-admin')

        await expect(restoreSnapshot('never-saved-snapshot')).rejects.toThrow(/unknown snapshot/)
    })

    test('a snapshot whose database another PostgreSQL major wrote is refused, and the live world is left as it was', async () => {
        const { dataDir } = await import('./data-dir')
        const { installedPostgresMajor, PgliteEngineMismatchError } = await import('./pglite-dialect')
        const { restoreSnapshot, saveSnapshot } = await import('./simulator-admin')
        await saveSnapshot('other-engine')
        // What a snapshot taken under another pglite major holds: a database whose PG_VERSION names that major.
        const other = (await installedPostgresMajor()) - 1
        const snapshotDb = path.join(dataDir('snapshots', 'other-engine'), 'pglite')
        mkdirSync(snapshotDb, { recursive: true })
        writeFileSync(path.join(snapshotDb, 'PG_VERSION'), `${other}\n`)
        const live = path.join(dataDir('emails'), 'email-after-snapshot.json')
        writeFileSync(live, JSON.stringify({ to: 'c@example.test' }))

        await expect(restoreSnapshot('other-engine')).rejects.toBeInstanceOf(PgliteEngineMismatchError)
        expect(existsSync(live)).toBe(true)
    })

    test('a rewrite requested from inside another is refused, not deadlocked, and the queue keeps working', async () => {
        const { resetWorld, resetWorldThen, saveSnapshot } = await import('./simulator-admin')

        // An app's preset half calling resetWorld() from inside the replay's turn would chain onto that
        // very turn and wait for itself forever. It must fail fast instead.
        await expect(resetWorldThen(() => resetWorld())).rejects.toThrow(/would deadlock/)
        // ...and the queue is not poisoned: the next rewrite runs normally.
        await expect(saveSnapshot('after-reentry')).resolves.toBeUndefined()
        // Ordinary concurrent callers (not re-entrant) still queue rather than being refused.
        await expect(Promise.all([resetWorld(), resetWorld()])).resolves.toEqual([undefined, undefined])
    })

    test('a snapshot neither saves nor restores the erasure log, and keeps its key; a reset wipes the log', async () => {
        const { dataDir } = await import('./data-dir')
        const { resetWorld, restoreSnapshot, saveSnapshot } = await import('./simulator-admin')
        const { devErasureLogKey } = await import('./erasure-log-key')
        // Object storage is not part of a database restore (safeinsights/sssb#101): the log a restore keeps is what
        // the tick's replay erases the restored people again from.
        const logDir = path.join(dataDir('storage'), 'personal-data-log', 'tenant')
        mkdirSync(logDir, { recursive: true })
        writeFileSync(path.join(logDir, 'before.json'), '{}')
        writeFileSync(path.join(dataDir('storage'), 'upload.txt'), 'kept by the snapshot')
        const key = await devErasureLogKey()

        await saveSnapshot('before-erasure')
        expect(existsSync(path.join(dataDir('snapshots'), 'before-erasure', 'storage', 'personal-data-log'))).toBe(
            false,
        )
        expect(existsSync(path.join(dataDir('snapshots'), 'before-erasure', 'storage', 'upload.txt'))).toBe(true)

        writeFileSync(path.join(logDir, 'after.json'), '{}')
        await restoreSnapshot('before-erasure')
        expect(readdirSync(logDir).sort()).toEqual(['after.json', 'before.json'])
        expect(existsSync(path.join(dataDir('storage'), 'upload.txt'))).toBe(true)
        expect(await devErasureLogKey()).toBe(key)

        await resetWorld()
        expect(existsSync(path.join(dataDir('storage'), 'personal-data-log'))).toBe(false)
        expect(await devErasureLogKey()).toBe(key)
    })

    test("a restore keeps the fake provider's erasure overlay, as a database restore leaves the provider; a reset wipes it", async () => {
        const { dataDir } = await import('./data-dir')
        const { resetWorld, restoreSnapshot, saveSnapshot } = await import('./simulator-admin')
        const { listAllPeople } = await import('./auth')
        // A deployment's identity provider is not in a database's backup: after a restore, what an erasure did to the
        // person's account stands, and the replay does not take the provider's half again (safeinsights/sssb#398).
        const member = listAllPeople().find((person) => person.memberships.length > 0)!
        const team = member.memberships[0]!.orgSlug
        const teams = () =>
            listAllPeople()
                .find((person) => person.id === member.id)
                ?.memberships.map((m) => m.orgSlug)
        const overlay = path.join(dataDir('auth'), 'erasure.json')

        await saveSnapshot('before-provider-erasure')
        // What an erasure's `removeFromOrgs` writes to the fake provider (./auth.ts), written here as it is, so the
        // test does not depend on the port's tenant confinement.
        writeFileSync(overlay, JSON.stringify({ deleted: [], leftOrgs: { [member.id]: [team] } }))
        expect(teams()).not.toContain(team)
        await saveSnapshot('after-provider-erasure')
        expect(existsSync(path.join(dataDir('snapshots'), 'after-provider-erasure', 'auth', 'erasure.json'))).toBe(
            false,
        )

        await restoreSnapshot('before-provider-erasure')
        expect(teams()).not.toContain(team)
        const live = readFileSync(overlay, 'utf8')
        // A snapshot that holds an overlay (saved before it was kept out of snapshots): the live one stands.
        writeFileSync(path.join(dataDir('snapshots'), 'before-provider-erasure', 'auth', 'erasure.json'), '{}')
        await restoreSnapshot('before-provider-erasure')
        expect(readFileSync(overlay, 'utf8')).toBe(live)

        // A reset is a new world: the provider's people come back whole.
        await resetWorld()
        expect(existsSync(overlay)).toBe(false)
        expect(teams()).toContain(team)
    })

    test("a restore keeps the fake provider's invitations as an erasure left them, and still restores its people; a reset wipes them", async () => {
        const { dataDir } = await import('./data-dir')
        const { resetWorld, restoreSnapshot, saveSnapshot } = await import('./simulator-admin')
        const authDir = dataDir('auth')
        const invites = path.join(authDir, 'invites.json')
        const people = path.join(authDir, 'people.json')
        const pending = [
            { id: 'invite-gone', email: 'gone@example.test', role: 'member', orgSlug: 'depot', invitedAt: '' },
        ]
        writeFileSync(invites, JSON.stringify(pending))
        writeFileSync(people, JSON.stringify([]))
        await saveSnapshot('before-revocation')
        // What an erasure's `revokeInvites` leaves in the provider, and a person who joined after the snapshot.
        writeFileSync(invites, JSON.stringify([]))
        writeFileSync(people, JSON.stringify([{ id: 'person-later' }]))

        await restoreSnapshot('before-revocation')
        // A deployment's identity provider is not in a database's backup: the revoked invitation stays revoked.
        expect(JSON.parse(readFileSync(invites, 'utf8'))).toEqual([])
        expect(JSON.parse(readFileSync(people, 'utf8'))).toEqual([])

        await resetWorld()
        expect(existsSync(invites)).toBe(false)
    })

    test("a restore keeps the fake provider's second factors as they are, so an erased person's never come back; a reset wipes them", async () => {
        const { dataDir } = await import('./data-dir')
        const { resetWorld, restoreSnapshot, saveSnapshot } = await import('./simulator-admin')
        const store = path.join(dataDir('auth'), 'second-factor.json')
        // The backup codes the people wrote down, which the demo fill reads, follow the store.
        const notebook = path.join(dataDir('auth'), 'backup-code-notebook.json')
        writeFileSync(
            store,
            JSON.stringify({ 'person-erased': { secret: 'JBSWY3DPEHPK3PXP', backupCodeHashes: ['h'] } }),
        )
        writeFileSync(notebook, JSON.stringify({ 'person-erased': ['abcde12345'] }))
        await saveSnapshot('before-forget')
        // What a deleted account's erasure leaves in the provider: nothing of the person.
        writeFileSync(store, JSON.stringify({}))
        writeFileSync(notebook, JSON.stringify({}))

        await restoreSnapshot('before-forget')
        // A deployment's identity provider is not in a database's backup: the factor stays gone, and a step a code was
        // taken at stays taken.
        expect(JSON.parse(readFileSync(store, 'utf8'))).toEqual({})
        expect(JSON.parse(readFileSync(notebook, 'utf8'))).toEqual({})
        expect(existsSync(path.join(dataDir('snapshots'), 'before-forget', 'auth', 'second-factor.json'))).toBe(false)
        expect(existsSync(path.join(dataDir('snapshots'), 'before-forget', 'auth', 'backup-code-notebook.json'))).toBe(
            false,
        )

        await resetWorld()
        expect(existsSync(store)).toBe(false)
        expect(existsSync(notebook)).toBe(false)
    })

    test('a wipe that failed after setting the erasure log aside puts it back before the next one', async () => {
        const { dataDir } = await import('./data-dir')
        const { restoreSnapshot, saveSnapshot } = await import('./simulator-admin')
        await saveSnapshot('aside')
        // What a failed restore leaves: the log set aside, none in the store.
        const aside = path.join(dataDir(), '.personal-data-log-kept', 'tenant')
        mkdirSync(aside, { recursive: true })
        writeFileSync(path.join(aside, 'kept.json'), '{}')
        await restoreSnapshot('aside')
        expect(readdirSync(path.join(dataDir('storage'), 'personal-data-log', 'tenant'))).toEqual(['kept.json'])
    })
})

describe('the snapshot cap (safeinsights/sssb#203)', () => {
    test('a new name past MAX_SNAPSHOTS is refused, an overwrite and a save after a delete are not', async () => {
        const { MAX_SNAPSHOTS, SnapshotLimitError, deleteSnapshot, listSnapshots, saveSnapshot } =
            await import('./simulator-admin')
        expect(MAX_SNAPSHOTS).toBe(20)
        const filled: string[] = ['race-a', 'race-b']
        for (let i = 0; listSnapshots().length < MAX_SNAPSHOTS - 1; i += 1) {
            filled.push(`cap-${i}`)
            await saveSnapshot(`cap-${i}`)
        }
        // One place left, two new names at once: they are counted one after the other, inside the queue.
        const both = await Promise.allSettled([saveSnapshot('race-a'), saveSnapshot('race-b')])
        expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected'])
        expect(listSnapshots()).toHaveLength(MAX_SNAPSHOTS)

        await expect(saveSnapshot('one-too-many')).rejects.toBeInstanceOf(SnapshotLimitError)
        expect(listSnapshots().map((s) => s.name)).not.toContain('one-too-many')

        const kept = listSnapshots()[0]!.name
        await expect(saveSnapshot(kept)).resolves.toBeUndefined()

        await deleteSnapshot(kept)
        await expect(saveSnapshot('one-too-many')).resolves.toBeUndefined()

        for (const name of [...filled, 'one-too-many']) {
            if (listSnapshots().some((s) => s.name === name)) await deleteSnapshot(name)
        }
    })
})
