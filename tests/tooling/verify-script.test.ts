import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * This repository's `pnpm verify` reports every failing check of its parallel group, not only the first
 * (safeinsights/sssb#111). concurrently's `--kill-others-on-fail` stopped the other checks when one failed, so a second
 * failure showed only once the first was fixed, after another full run; a stopped check printed `exited with code
 * SIGTERM`, which reads as interrupted, not failed. Without it every check runs to the end, and concurrently still
 * exits non-zero when any one fails (its default `--success all`). The generated workspace's verify is held to
 * the same by `verifyGateProblems` (scripts/pack-and-consume/checks.mjs), which refuses `--kill-others` in a script
 * verify reaches, and which `create-generate.test.ts` and pack and consume apply.
 */
const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const verify: string = JSON.parse(readFileSync(`${ROOT}package.json`, 'utf8')).scripts.verify

describe("this repository's pnpm verify", () => {
    it('runs its checks in parallel with concurrently, every one to the end, failing if any fails', () => {
        const group = /^concurrently (.*?) && /.exec(verify)?.[1]
        expect(group).toBeDefined()
        expect(group).not.toMatch(/--kill-others/)
        expect(group).not.toMatch(/--success/)
        expect(group).toMatch(/'pnpm:typecheck' 'pnpm:lint' 'pnpm:test:unit'/)
    })

    it('stops the steps after the group at the first that fails', () => {
        const after = verify.replace(/^concurrently .*? && /, '')
        expect(after.split(' && ').every((step) => /^pnpm [\w:-]+$/.test(step))).toBe(true)
    })
})
