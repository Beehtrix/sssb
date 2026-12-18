import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * WHAT SSSB'S PACKAGES SHIP CITES WHAT AN ADOPTER CAN OPEN (safeinsights/sssb#915, after #861). An agent in a
 * workspace reads the packages' prose under `node_modules` and on npm: each package's `description` and the markdown it
 * ships (its README, the kit's READMEs and its guide). None of it may send that agent to an ADR, a spike, SSSB's decision
 * log or a path under SSSB's `docs/`, none of which a workspace has. A URL to SSSB's repository is fine: it opens.
 */
const CITES = /\bADRs?[- ]?\d{1,4}|\bspikes?\b|\bdecision[- ]log\b|(?<!https?:\/\/\S*)(?<![\w.-])docs\/[\w-]/i

/** Every `@sssb/*` package of the workspace, by its directory. */
function sssbPackages(): string[] {
    return execFileSync('git', ['ls-files', 'packages/*/package.json'], { encoding: 'utf8' })
        .split('\n')
        .filter(Boolean)
        .map((file) => path.dirname(file))
        .filter((dir) => JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')).name?.startsWith('@sssb/'))
}

/**
 * The markdown a package ships: its README (npm always packs it) and any `.md` under the directories its `files`
 * allowlist names, but a changelog, whose entries are dated records.
 */
function shippedMarkdown(dir: string): string[] {
    const files: string[] = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')).files ?? []
    const roots = files.filter((entry) => !entry.startsWith('!'))
    return execFileSync('git', ['ls-files', `${dir}/*.md`, `${dir}/**/*.md`], { encoding: 'utf8' })
        .split('\n')
        .filter(Boolean)
        .filter((file) => !/(^|\/)CHANGELOG\.md$/.test(file))
        .filter((file) => {
            const rel = path.relative(dir, file)
            return rel === 'README.md' || roots.some((root) => rel === root || rel.startsWith(`${root}/`))
        })
}

describe("what SSSB's packages ship", () => {
    const packages = sssbPackages()

    it('are found (a walk that found none would pass vacuously)', () => {
        expect(packages.length).toBeGreaterThanOrEqual(5)
        expect(packages.flatMap(shippedMarkdown).length).toBeGreaterThanOrEqual(packages.length)
    })

    it('describe themselves citing nothing a workspace lacks', () => {
        const cites = packages
            .map((dir) => [dir, JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')).description ?? ''])
            .filter(([, description]) => CITES.test(description))
            .map(([dir, description]) => `${dir}/package.json description: ${description}`)
        expect(cites).toEqual([])
    })

    it('ship markdown citing nothing a workspace lacks', () => {
        const cites: string[] = []
        for (const file of packages.flatMap(shippedMarkdown)) {
            readFileSync(file, 'utf8')
                .split('\n')
                .forEach((line, index) => {
                    if (CITES.test(line)) cites.push(`${file}:${index + 1}: ${line.trim()}`)
                })
        }
        expect(cites).toEqual([])
    })
})
