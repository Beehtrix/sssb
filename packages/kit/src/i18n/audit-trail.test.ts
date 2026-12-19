import { createTranslator } from 'next-intl'
import { describe, expect, test } from 'vitest'
import enFramework from './messages/en.json'
import esFramework from './messages/es.json'
import { mergeMessages, type MessageTree } from './messages'
import {
    type AuditTranslator,
    auditActionLabel,
    auditActorLabel,
    auditActorsOf,
    auditWhich,
    describeAuditEvent,
    FRAMEWORK_AUDIT_ACTIONS,
    resolveAuditActor,
} from '../core/audit'

// Reading a framework audit row as one line (safeinsights/sssb#455), `@sssb/kit/core/audit`, through next-intl's own
// translator over the framework catalog merged with an app's, as every load site merges them. Here rather than beside
// the module, since a test in `core` may not import next-intl either.

const APP: MessageTree = {
    auditActions: {
        docket: {
            created: 'filed a docket',
            flagged: 'flagged a docket',
            bold: 'filed <b>a</b> docket',
            numbered: 'filed docket {reference}',
            chosen: '{priority, select, high {urgently} other {}} filed a docket',
            quoted: "filed a '{literal}' docket",
        },
        ticket: { created: 'opened a ticket' },
    },
}

function translator(framework: MessageTree, app: MessageTree = APP): AuditTranslator {
    // next-intl's translator, as `getTranslations()` gives it: the helpers take it as it is.
    return createTranslator({ locale: 'en', messages: mergeMessages(framework, app) })
}

const t = translator(enFramework as MessageTree)
const ORG = '00000000-0000-4000-8000-000000000001'
const OTHER_ORG = '00000000-0000-4000-8000-000000000002'

const members = [
    { id: 'user_ada', name: 'Ada Lovelace', email: 'ada@example.test', status: 'active' as const },
    { id: 'user_bo', name: null, email: 'bo@example.test', status: 'active' as const },
    { id: 'inv_cy', name: 'Cy Invited', email: 'cy@example.test', status: 'invited' as const },
]

function leaves(tree: MessageTree, prefix = ''): string[] {
    return Object.entries(tree).flatMap(([key, value]) =>
        typeof value === 'string' ? [`${prefix}${key}`] : leaves(value, `${prefix}${key}.`),
    )
}

describe('the framework catalog labels every framework verb', () => {
    test.each([
        ['en', enFramework],
        ['es', esFramework],
    ])('%s', (_locale, catalog) => {
        const labelled = new Set(leaves((catalog as MessageTree)['auditTrail'] as MessageTree))
        for (const action of FRAMEWORK_AUDIT_ACTIONS) expect(labelled, action).toContain(`actions.${action}`)
        // And labels nothing else: a verb removed from the list takes its label with it.
        const actions = [...labelled].filter((key) => key.startsWith('actions.')).map((key) => key.slice(8))
        expect(actions.sort()).toEqual([...FRAMEWORK_AUDIT_ACTIONS].sort())
    })
})

describe('the translator', () => {
    test('one typed to its catalog is taken as it comes, as an app that declares its messages type has it', () => {
        // The JSON import's own type: next-intl narrows this translator's keys to the catalog's paths.
        const typed = createTranslator({ locale: 'en', messages: enFramework })
        expect(auditActionLabel(typed, { action: 'webhook.delivered' })).toBe('delivered a webhook event')
    })
})

describe('what: auditActionLabel', () => {
    test("a framework verb reads from the framework catalog, in the reader's language", () => {
        expect(auditActionLabel(t, { action: 'schedule.fired' })).toBe('ran a scheduled job')
        const es = translator(esFramework as MessageTree)
        expect(auditActionLabel(es, { action: 'schedule.fired' })).toBe('ejecutó una tarea programada')
    })

    test("an app verb reads from the app's catalog", () => {
        expect(auditActionLabel(t, { action: 'docket.created', detail: { reference: 'D-7' } })).toBe('filed a docket')
        expect(auditActionLabel(t, { action: 'docket.flagged' })).toBe('flagged a docket')
    })

    test("an app verb the app's catalog does not label reads as the verb itself", () => {
        expect(auditActionLabel(t, { action: 'docket.archived' })).toBe('docket.archived')
        expect(auditActionLabel(translator(enFramework as MessageTree, {}), { action: 'docket.flagged' })).toBe(
            'docket.flagged',
        )
    })

    test("a label that is not plain text, a branch of the catalog, or an inherited name reads as the verb, and next-intl's onError is never called", () => {
        const errors: string[] = []
        const strict = createTranslator({
            locale: 'en',
            messages: mergeMessages(enFramework as MessageTree, APP),
            onError: (error) => errors.push(error.code),
        })
        // A label with an ICU argument, a select, an escaped brace or a rich-text tag: nothing a row holds is formatted.
        for (const action of ['docket.numbered', 'docket.chosen', 'docket.quoted', 'docket.bold'])
            expect(auditActionLabel(strict, { action, detail: { reference: 'D-7', priority: 'high' } })).toBe(action)
        // A verb that names a branch of the catalog, not a label.
        expect(auditActionLabel(strict, { action: 'ticket' })).toBe('ticket')
        // Names every object inherits.
        expect(auditActionLabel(strict, { action: 'constructor' })).toBe('constructor')
        expect(auditActionLabel(strict, { action: 'ticket.toString' })).toBe('ticket.toString')
        expect(auditActorLabel(strict, { kind: 'system', name: 'toString' })).toBe('System')
        expect(errors).toEqual([])
    })

    test('a translator with a namespace is refused, saying why', () => {
        const scoped = createTranslator({
            locale: 'en',
            namespace: 'auditTrail',
            messages: mergeMessages(enFramework as MessageTree, APP),
        })
        expect(() => auditActionLabel(scoped as unknown as AuditTranslator, { action: 'schedule.fired' })).toThrow(
            /no namespace/,
        )
    })

    test('a verb that is not a key path is never looked up, and comes back as text', () => {
        expect(auditActionLabel(t, { action: 'auditTrail..line' })).toBe('auditTrail..line')
        expect(auditActionLabel(t, { action: '<b>x</b>' })).toBe('<b>x</b>')
    })
})

describe('which: auditWhich', () => {
    test.each([
        ['schedule.fired', { jobKind: 'fixture-digest', jobId: 'j1' }, 'fixture-digest'],
        ['schedule.disabled', { reason: 'spec does not parse', jobKind: 'fixture-digest' }, 'fixture-digest'],
        ['webhook.delivered', { eventKind: 'docket.filed', endpointId: 'e1', attempts: 1 }, 'docket.filed'],
        ['webhook.dead', { eventKind: 'docket.filed', reason: 'endpoint-disabled' }, 'docket.filed'],
        ['membership.invited', { role: 'admin' }, 'admin'],
        ['job.submitted', { jobKind: 'fixture-export' }, 'fixture-export'],
        ['agreement.accepted', { version: 3 }, '3'],
        ['inbound-email.received', { outcome: 'unmatched', cause: 'declined' }, 'unmatched'],
        ['org.time-zone-set', { timeZone: 'Europe/Madrid' }, 'Europe/Madrid'],
    ])('%s says which from its detail', (action, detail, which) => {
        expect(auditWhich({ action, detail })).toBe(which)
    })

    test('a team time zone cleared back to the default says no zone', () => {
        expect(auditWhich({ action: 'org.time-zone-set', detail: { timeZone: null } })).toBeNull()
    })

    test('a row written before its verb carried the detail says nothing more', () => {
        expect(auditWhich({ action: 'schedule.fired', detail: null })).toBeNull()
        expect(auditWhich({ action: 'schedule.fired' })).toBeNull()
    })

    test("an app verb's which is the app's to put in its own label", () => {
        expect(auditWhich({ action: 'docket.created', detail: { reference: 'D-7' } })).toBeNull()
    })

    test('a value that is not a scalar is not repeated, and a long one is clipped', () => {
        expect(auditWhich({ action: 'schedule.fired', detail: { jobKind: { nested: true } } })).toBeNull()
        const long = auditWhich({ action: 'schedule.fired', detail: { jobKind: 'k'.repeat(500) } })
        expect(Array.from(long ?? '').length).toBeLessThanOrEqual(120)
    })
})

describe('who: resolveAuditActor', () => {
    const actors = auditActorsOf(ORG, members)

    test("a member of the row's org is named, by name or else by address", () => {
        expect(resolveAuditActor({ orgId: ORG, actorUserId: 'user_ada' }, actors)).toEqual({
            kind: 'person',
            id: 'user_ada',
            label: 'Ada Lovelace',
        })
        expect(resolveAuditActor({ orgId: ORG, actorUserId: 'user_bo' }, actors)).toMatchObject({
            label: 'bo@example.test',
        })
    })

    test("a member's name is clipped like any other value the line repeats", () => {
        const long = auditActorsOf(ORG, [
            { id: 'user_long', name: 'n'.repeat(500), email: 'l@example.test', status: 'active' },
        ])
        const view = resolveAuditActor({ orgId: ORG, actorUserId: 'user_long' }, long)
        expect(Array.from(auditActorLabel(t, view)).length).toBeLessThanOrEqual(120)
    })

    test('a pending invitation is no person: its id is never matched', () => {
        expect(resolveAuditActor({ orgId: ORG, actorUserId: 'inv_cy' }, actors)).toMatchObject({ label: null })
    })

    test("a row of another org is never named from this org's members", () => {
        expect(resolveAuditActor({ orgId: OTHER_ORG, actorUserId: 'user_ada' }, actors)).toEqual({
            kind: 'person',
            id: 'user_ada',
            label: null,
        })
        expect(resolveAuditActor({ orgId: ORG, actorUserId: 'user_ada' }, null)).toMatchObject({ label: null })
    })

    test("an erased person's pseudonym comes back unchanged, and nothing is looked up for it", () => {
        const pseudonym = 'erased:6f1c2a9e-1b7d-4c3e-9a55-0d2f8e4b7c61'
        // A member list that somehow held the pseudonym as an id still names nobody: an id with a `:` is never a
        // person's, so the names in hand never hold one.
        const trap = auditActorsOf(ORG, [
            { id: pseudonym, name: 'Re Identified', email: 're@example.test', status: 'active' },
        ])
        const names = new Proxy(trap.names, {
            get(target, key, receiver) {
                if (key === 'get' || key === 'has') throw new Error('looked up an erased person')
                return Reflect.get(target, key, receiver) as unknown
            },
        })
        const view = resolveAuditActor({ orgId: ORG, actorUserId: pseudonym }, { orgId: ORG, names })
        expect(view).toEqual({ kind: 'erased', pseudonym })
        expect(trap.names.size).toBe(0)
        // The line does not print the pseudonym either: it would tie the person's rows together for every reader.
        expect(auditActorLabel(t, view)).toBe('An erased person')
        expect(auditActorLabel(t, view)).not.toContain('Re Identified')
    })

    test("SSSB's own writers and machines are labelled, never looked up", () => {
        expect(resolveAuditActor({ orgId: ORG, actorUserId: 'system:scheduler' }, actors)).toEqual({
            kind: 'system',
            name: 'scheduler',
        })
        expect(auditActorLabel(t, { kind: 'system', name: 'scheduler' })).toBe('The scheduler')
        expect(auditActorLabel(t, { kind: 'system', name: 'not-a-writer' })).toBe('System')
        expect(auditActorLabel(t, { kind: 'system', name: 'actor.system' })).toBe('System')
        const machine = resolveAuditActor({ orgId: ORG, actorUserId: 'service-key:k1' }, actors)
        expect(machine).toEqual({ kind: 'machine', id: 'service-key:k1' })
        expect(auditActorLabel(t, machine)).toBe('A service credential (service-key:k1)')
    })

    test('a person the names do not hold is someone, not an id', () => {
        expect(auditActorLabel(t, { kind: 'person', id: 'user_gone', label: null })).toBe('Someone')
    })
})

describe('the whole line: describeAuditEvent', () => {
    const actors = auditActorsOf(ORG, members)

    test('what, which and who, from the helpers alone', () => {
        expect(
            describeAuditEvent(
                t,
                {
                    orgId: ORG,
                    actorUserId: 'system:scheduler',
                    action: 'schedule.fired',
                    detail: { jobKind: 'fixture-digest', jobId: 'j1' },
                },
                actors,
            ),
        ).toBe('The scheduler: ran a scheduled job (fixture-digest)')
        expect(
            describeAuditEvent(
                t,
                { orgId: ORG, actorUserId: 'user_ada', action: 'membership.invited', detail: { role: 'admin' } },
                actors,
            ),
        ).toBe('Ada Lovelace: invited someone to the team (admin)')
        expect(
            describeAuditEvent(
                t,
                { orgId: ORG, actorUserId: 'user_bo', action: 'docket.created', detail: { reference: 'D-7' } },
                actors,
            ),
        ).toBe('bo@example.test: filed a docket')
    })

    test("an erased person's row reads with the pseudonym and nothing that names them", () => {
        const pseudonym = 'erased:0b1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4d'
        const line = describeAuditEvent(
            t,
            { orgId: ORG, actorUserId: pseudonym, action: 'agreement.accepted', detail: { version: 2 } },
            actors,
        )
        expect(line).toBe('An erased person: accepted an agreement (2)')
        expect(line).not.toContain(pseudonym)
    })

    test('in Spanish', () => {
        const es = translator(esFramework as MessageTree)
        expect(
            describeAuditEvent(
                es,
                { orgId: ORG, actorUserId: 'system:webhooks', action: 'webhook.dead', detail: { eventKind: 'x.y' } },
                actors,
            ),
        ).toBe('El envío de webhooks: dejó de intentar entregar un evento de webhook (x.y)')
    })
})
