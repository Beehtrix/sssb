import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * The app guide's core (`packages/kit/src/guide.md`) is loaded into every session of every agent working on an app,
 * and every subagent it starts: it stays under a byte budget, and the detail goes in its topic files
 * (`packages/kit/src/guide/`), which the core names and agents read on demand (safeinsights/sssb#846, #847). The
 * budget is the maintainer's decision; raise it only by deciding to.
 */
const GUIDE = path.resolve(__dirname, '../../packages/kit/src/guide.md')
const TOPICS = path.resolve(__dirname, '../../packages/kit/src/guide')
const CORE_BUDGET_BYTES = 15 * 1024

describe("the app guide's core", () => {
    it(`stays under ${CORE_BUDGET_BYTES} bytes`, () => {
        const size = statSync(GUIDE).size
        expect(
            size,
            `packages/kit/src/guide.md is ${size} bytes, over its budget of ${CORE_BUDGET_BYTES}: move detail into a ` +
                'topic file under packages/kit/src/guide/ and leave the core a one-line rule, or its row in the topic table',
        ).toBeLessThanOrEqual(CORE_BUDGET_BYTES)
    })

    it("is imported, with every topic, by SSSB's own CLAUDE.md, so a maintainer holds every rule", () => {
        const imports = readFileSync(path.resolve(__dirname, '../../CLAUDE.md'), 'utf8')
            .split('\n')
            .filter((line) => line.startsWith('@packages/kit/src/guide'))
            .sort()
        const topics = readdirSync(TOPICS)
            .filter((name) => name.endsWith('.md'))
            .map((name) => `@packages/kit/src/guide/${name}`)
        expect(imports).toEqual(['@packages/kit/src/guide.md', ...topics].sort())
    })

    it('names every topic file in its table, and no topic it does not ship', () => {
        const core = readFileSync(GUIDE, 'utf8')
        const named = [...core.matchAll(/\|\s*`([a-z-]+)`\s*\|\s*$/gm)].map((match) => match[1]).sort()
        const shipped = readdirSync(TOPICS)
            .filter((name) => name.endsWith('.md'))
            .map((name) => name.replace(/\.md$/, ''))
            .sort()
        expect(named).toEqual(shipped)
    })
})
