import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { createTranslator } from 'next-intl'
import { describe, expect, it } from 'vitest'
import en from './messages/en.json'
import es from './messages/es.json'
import type { MessageTree } from './messages'
import { type AuditTranslator, auditActorLabel, resolveAuditActor } from '../core/audit'
import { auditSystemWriters } from '../core/audit-list'

// SSSB's own writers (`system:<name>`, safeinsights/sssb#557): every one the kit's code writes as an actor is labelled
// in both catalogs, so a row of theirs never reads as "System" for want of a label, and the list offers each one in
// its "Who" filter. The writers are read from the source, so a new writer without a label fails here.

const SRC = path.resolve(import.meta.dirname, '..')

/** Every module of the kit's own code: tests, stories and proofs (which write made-up ids on purpose) left out. */
function sourceFiles(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) return sourceFiles(full)
        if (!/\.tsx?$/.test(entry.name) || /\.(test|stories)\.tsx?$/.test(entry.name)) return []
        if (/-proofs\.ts$/.test(entry.name)) return []
        return [full]
    })
}

/** The writers' names the code holds as string literals: `'system:scheduler'`, `"system:…"` or `` `system:…` ``. */
function writtenWriters(): Map<string, string[]> {
    const found = new Map<string, string[]>()
    for (const file of sourceFiles(SRC)) {
        for (const match of readFileSync(file, 'utf8').matchAll(/['"`]system:([a-z0-9][a-z0-9-]*)['"`]/gi)) {
            const name = match[1]!
            found.set(name, [...(found.get(name) ?? []), path.relative(SRC, file)])
        }
    }
    return found
}

const translators: Record<string, AuditTranslator> = {
    en: createTranslator({ locale: 'en', messages: en as MessageTree }) as unknown as AuditTranslator,
    es: createTranslator({ locale: 'es', messages: es as MessageTree }) as unknown as AuditTranslator,
}

describe("SSSB's system writers", () => {
    it('are found in the source, the ones the list has always shown among them', () => {
        const names = [...writtenWriters().keys()]
        for (const known of ['scheduler', 'webhooks', 'inbound-email', 'erasure-replay', 'audit-retention'])
            expect(names).toContain(known)
    })

    it('each have a label of their own in every catalog, which the list offers them by', () => {
        const missing: string[] = []
        for (const [name, files] of writtenWriters()) {
            for (const [locale, t] of Object.entries(translators)) {
                const label = auditActorLabel(t, { kind: 'system', name })
                if (!auditSystemWriters(t).includes(name) || label === auditActorLabel(t, { kind: 'system', name: '' }))
                    missing.push(`${locale}: auditTrail.systemActors.${name} (written in ${files.join(', ')})`)
            }
        }
        expect(missing).toEqual([])
    })

    it('read as "System", never "Someone", when a writer has no label or a malformed name', () => {
        for (const id of ['system:no-such-writer', 'system:', 'system:Not a name', 'system:toString']) {
            const actor = resolveAuditActor({ orgId: 'depot', actorUserId: id }, null)
            expect(actor.kind, id).toBe('system')
            expect(auditActorLabel(translators['en']!, actor), id).toBe('System')
            expect(auditActorLabel(translators['es']!, actor), id).toBe('Sistema')
        }
    })
})
