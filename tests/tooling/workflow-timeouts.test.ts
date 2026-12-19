import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { jobsWithoutTimeout } from '../support/workflow-timeouts'

/**
 * Every CI job sets `timeout-minutes` (safeinsights/sssb#981): without one, a hung step (a cache restore that never
 * returns) holds the runner and the pull request's checks for GitHub's default of six hours. A job that calls a
 * reusable workflow cannot take one; the called workflow's jobs carry theirs. The generated workspace's workflow is held
 * to the same in `create-generate.test.ts`.
 */
const ROOT = fileURLToPath(new URL('../..', import.meta.url))

describe('timeout-minutes on every CI job', () => {
    // every workflow this repository runs, so a new one is held to it the day it lands
    const workflows = readdirSync(path.join(ROOT, '.github/workflows')).filter((f) => /\.ya?ml$/.test(f))
    it.each(workflows)('.github/workflows/%s', (file) => {
        expect(jobsWithoutTimeout(readFileSync(path.join(ROOT, '.github/workflows', file), 'utf8'))).toEqual([])
    })

    it('covers the workflows CI and releases run', () => {
        expect(workflows).toEqual(expect.arrayContaining(['checks.yml', 'app-checks.yml', 'release.yml']))
    })

    it('names a job with none or a bad one, and spares a reusable-workflow call', () => {
        const text = [
            'jobs:',
            '    a:',
            '        runs-on: ubuntu-latest',
            '        steps: []',
            '    b:',
            '        runs-on: ubuntu-latest',
            '        timeout-minutes: 0',
            '    c:',
            '        uses: ./.github/workflows/app-checks.yml',
            '    d:',
            '        runs-on: ubuntu-latest',
            '        timeout-minutes: 10',
            '    e:',
            '        runs-on: ubuntu-latest',
            '        timeout-minutes: ${{ inputs.minutes }}',
            '    f:',
            '        runs-on: ubuntu-latest',
            "        timeout-minutes: '10'",
            '',
        ].join('\n')
        expect(jobsWithoutTimeout(text)).toEqual(['a', 'b', 'f'])
    })
})
