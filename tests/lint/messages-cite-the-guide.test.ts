import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import sssb from '@sssb/eslint-plugin'
import { describe, expect, it } from 'vitest'
import * as patterns from '../../packages/eslint-plugin/src/patterns.js'
import { PROBES } from '../../packages/eslint-plugin/src/probes.js'
import { lint } from './lint-text'

/**
 * WHAT AN APP'S AGENT READS WHEN A FENCE FIRES (safeinsights/sssb#861). Every `sssb/*` finding an app or a workspace
 * package can meet ends with the topic or section of SSSB's guide that holds its rule. Every workspace carries the
 * guide: `.claude/sssb-guide.md`, its topics in `.claude/sssb-guide/`. A finding cites nothing a workspace lacks: an
 * ADR, a spike, SSSB's own `CLAUDE.md` or `CONTRIBUTING.md`, or a doc under SSSB's `docs/`.
 *
 * Two readings, since neither sees everything. The findings themselves: the fence probes `sssb check-fences` runs,
 * linted through this repository's config at the starter's own path (a rule that resolves the app, as
 * `sssb/no-unfenced-import` does, fires only in a real one), each probe's rules seen to fire. That covers the messages
 * a pattern supplies (`{{rule}}`), which a rule's metadata does not hold, and every message `patterns.js` exports is
 * read on its own too, so a pattern no probe reaches is held as well. The probes for an app's own vendors are left
 * out: the starter declares none, and their rules' messages are the same patterns'. And the metadata: every other
 * message of every rule the app and package presets turn on, which covers the findings no probe provokes.
 */
const UNREACHABLE = /\bADR-?\d{4}\b|\bspikes?\b|\bCLAUDE\.md\b|\bCONTRIBUTING\.md\b|\bdocs\/(recipes|adr)\//i
const GUIDE_POINTER = /\(SSSB's guide, (?:topic `([a-z-]+)`|"([A-Za-z ,]+)")\)\.?$/
const STARTER = 'apps/starter'

const guide = readFileSync('packages/kit/src/guide.md', 'utf8')

/** What is wrong with one message: what it cites that a workspace lacks, and its guide pointer. */
function problemsOf(where: string, message: string): string[] {
    const problems: string[] = []
    if (UNREACHABLE.test(message)) problems.push(`${where} cites what a workspace does not have: ${message}`)
    const pointer = GUIDE_POINTER.exec(message)
    if (!pointer) return [...problems, `${where} does not end with a guide pointer: ${message}`]
    const [, topic, section] = pointer
    if (topic !== undefined && !existsSync(`packages/kit/src/guide/${topic}.md`))
        problems.push(`${where} names a topic the guide does not have: ${topic}`)
    if (section !== undefined && !guide.includes(`\n## ${section}\n`))
        problems.push(`${where} names a section the guide's core does not have: ${section}`)
    return problems
}

describe('the fences, as an app meets them', () => {
    it("fire every probe's rules, and every finding ends with its guide pointer", async () => {
        const problems: string[] = []
        for (const probe of PROBES) {
            const found = (await lint(path.join(STARTER, probe.path), probe.code)).filter(({ rule }) =>
                rule.startsWith('sssb/'),
            )
            // A rule that did not fire would leave its messages unread, and the case would pass vacuously.
            for (const rule of probe.fires)
                if (!found.some((finding) => finding.rule === rule))
                    problems.push(`${probe.path}: ${rule} did not fire`)
            for (const { rule, message } of found) problems.push(...problemsOf(`${probe.path}: ${rule}`, message))
        }
        expect(problems).toEqual([])
    })

    it('hold every message of every rule the app and package presets turn on to the same', async () => {
        const root = path.resolve(STARTER)
        const configs = [...(await sssb.configs.app({ root })), ...(await sssb.configs.package({ root }))]
        const on = new Set(
            configs.flatMap((config) => Object.keys(config.rules ?? {})).filter((id) => id.startsWith('sssb/')),
        )
        expect(on.size).toBeGreaterThan(10)
        const problems: string[] = []
        for (const id of on) {
            const messages = sssb.rules[id.slice('sssb/'.length)]?.meta?.messages ?? {}
            for (const [messageId, message] of Object.entries(messages)) {
                // A message that ends in the pattern's own text (`{{rule}}`) is held in its findings, above.
                if (message.endsWith('{{rule}}')) continue
                problems.push(...problemsOf(`${id} (${messageId})`, message))
            }
        }
        expect(problems).toEqual([])
    })

    it("hold every pattern message to the same, but the framework fence, which holds in SSSB's own packages alone", () => {
        // The framework fence (the kit reaches an app only through the seam, and its core stays pure): no app or
        // workspace package meets these, and SSSB's maintainers, who do, have the ADRs they cite.
        const frameworkOnly = new Set(['appCodePatterns', 'coreFrameworkPattern', 'nodeModulesPathPattern'])
        const problems: string[] = []
        let read = 0
        for (const [name, value] of Object.entries(patterns)) {
            if (frameworkOnly.has(name)) continue
            for (const item of Array.isArray(value) ? value : [value]) {
                const message: unknown =
                    typeof item === 'object' && item !== null && 'message' in item ? item.message : undefined
                if (typeof message !== 'string') continue
                read += 1
                problems.push(...problemsOf(`patterns.js ${name}`, message))
            }
        }
        expect(read).toBeGreaterThan(10)
        expect(problems).toEqual([])
    })
})
