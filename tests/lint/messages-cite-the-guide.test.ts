import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { PROBE, PROBES, vendorProbes } from '../../packages/eslint-plugin/src/probes.js'
import { APP, lint } from './lint-text'

/**
 * WHAT AN APP'S AGENT READS WHEN A FENCE FIRES (safeinsights/sssb#861). Every `sssb/*` finding an app can meet points at
 * SSSB's guide, which every workspace carries (`.claude/sssb-guide.md`, its topics in `.claude/sssb-guide/`), and at
 * nothing it does not have: an ADR, a spike, SSSB's own `CLAUDE.md` or `CONTRIBUTING.md`, or a doc under SSSB's `docs/`. The findings are the
 * ones `sssb check-fences` provokes in an app, linted through this repository's real config at a path in an app (the
 * fence probes, `@sssb/eslint-plugin`'s `probes.js`, plus a vendor of the app's own); a workspace package's fences raise
 * the same messages, from the same patterns.
 */
const UNREACHABLE = /\bADR-?\d{4}\b|\bspikes?\b|\bCLAUDE\.md\b|\bCONTRIBUTING\.md\b|\bdocs\/(recipes|adr)\//i
const GUIDE_POINTER = /\(SSSB's guide, (?:topic `([a-z-]+)`|"([A-Za-z ,]+)")\)\.?$/

async function findings() {
    const probes = [...PROBES, ...vendorProbes(['stripe'])]
    const all = await Promise.all(probes.map((probe) => lint(path.join(APP, probe.path), probe.code)))
    return all.flat().filter((finding) => finding.rule.startsWith('sssb/'))
}

describe('the fences, as an app meets them', () => {
    it('raise findings at all (a probe set that raised none would pass vacuously)', async () => {
        expect(PROBE).toBeTruthy()
        expect((await findings()).length).toBeGreaterThan(20)
    })

    it('cite no ADR, spike, SSSB CLAUDE.md or SSSB doc, which a workspace does not have', async () => {
        const cites = (await findings()).filter(({ message }) => UNREACHABLE.test(message))
        expect(cites.map(({ rule, message }) => `${rule}: ${message}`)).toEqual([])
    })

    it('end with the guide topic or section that holds the rule, and each one exists', async () => {
        const guide = readFileSync('packages/kit/src/guide.md', 'utf8')
        const problems: string[] = []
        for (const { rule, message } of await findings()) {
            const pointer = GUIDE_POINTER.exec(message)
            if (!pointer) {
                problems.push(`${rule} ends with no guide pointer: ${message}`)
                continue
            }
            const [, topic, section] = pointer
            if (topic !== undefined && !existsSync(`packages/kit/src/guide/${topic}.md`))
                problems.push(`${rule} names a topic the guide does not have: ${topic}`)
            if (section !== undefined && !guide.includes(`\n## ${section}\n`))
                problems.push(`${rule} names a section the guide's core does not have: ${section}`)
        }
        expect(problems).toEqual([])
    })
})
