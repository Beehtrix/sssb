import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse as parseYaml } from 'yaml'
import { describe, expect, it } from 'vitest'
import { CASES_FILE, CONFIG_FILE } from '../../packages/tools/src/gitleaks-check.js'

/**
 * Owner review of what the secret-scan job takes from a pull request's own tree (safeinsights/sssb#902). A
 * `pull_request` run takes the workflow, the range script and every module `sssb check-gitleaks` loads from the pull
 * request's head, so a pull request that edits one (a check that returns early, a range that reads nothing) switches the
 * scan off for itself, and stays green. Moving a file elsewhere closes nothing, since the workflow that runs it comes
 * from the head too; what stops it is review: `CODEOWNERS`, whose owners the default branch's `require-pr` ruleset
 * must hear from on a pull request into it (not on one into an `int-*` branch, whose changes reach the default branch
 * only through such a pull request; and an approval given there survives a later push). This file derives the list
 * from the job itself (every word of its `run` scripts that names a file in the repository, whatever runs it, the files
 * its steps' `with` inputs name, the modules those load and the files they name beside them, as literal specifiers: a
 * path built at run time is not followed), and fails one that no entry owns, or that another owner than the workflow's
 * own does. A command the job runs that this file does not know fails too, so a new one is read here first. It checks
 * that an entry names an owner, not that GitHub knows the owner or that they can write to the repository; GitHub
 * ignores an entry whose owner is neither.
 */
const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const WORKFLOW = '.github/workflows/checks.yml'

type Entry = { pattern: string; owners: string[]; regex: RegExp }

/**
 * `CODEOWNERS`' entries, read as GitHub reads the forms it uses: a path from the root (`/a/b`), a directory and what is
 * under it (`/a/`), and `*` for any characters but `/`. An unanchored pattern, `**` and the like fail here, so a form
 * this reading does not know is never taken for a match.
 */
function codeowners(text: string): Entry[] {
    return text
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line !== '' && !line.startsWith('#'))
        .map((line) => {
            const [pattern = '', ...owners] = line.split(/\s+/)
            if (!/^\/[A-Za-z0-9._*/-]*$/.test(pattern) || pattern.includes('**'))
                throw new Error(`a CODEOWNERS pattern this test cannot read: ${pattern}`)
            const body = pattern
                .slice(1)
                .split('*')
                .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
                .join('[^/]*')
            const regex = new RegExp(`^${body}${pattern.endsWith('/') ? '' : '(?:/|$)'}`)
            return { pattern, owners, regex }
        })
}

/** Who owns `file`: the last entry that matches it, as GitHub reads the file. */
function ownersOf(entries: readonly Entry[], file: string): string[] {
    return entries.filter((entry) => entry.regex.test(file)).at(-1)?.owners ?? []
}

/** The job's steps: their `run` scripts, and the files their `with` inputs name (`node-version-file: .nvmrc`). */
function jobSteps(): { runs: string[]; inputFiles: string[] } {
    const workflow = parseYaml(readFileSync(path.join(ROOT, WORKFLOW), 'utf8')) as {
        jobs: Record<string, { steps: { run?: string; with?: Record<string, unknown> }[] }>
    }
    const steps = workflow.jobs['secret-scan']?.steps
    if (!steps) throw new Error('no secret-scan job')
    return {
        runs: steps.flatMap((step) => (step.run === undefined ? [] : [step.run])),
        inputFiles: steps.flatMap((step) =>
            Object.entries(step.with ?? {}).flatMap(([key, value]) =>
                key.endsWith('-file') && typeof value === 'string' ? [value] : [],
            ),
        ),
    }
}

/** The repository files a module loads or reads beside itself: its relative imports, and `new URL('./…', import.meta.url)`. */
function reaches(file: string): string[] {
    const text = readFileSync(path.join(ROOT, file), 'utf8')
    const found = new Set<string>()
    const statics = /^\s*(?:import|export)\b[^'"`;]*?\bfrom\s+['"](\.{1,2}\/[^'"]+)['"]/gm
    const bare = /^\s*import\s+['"](\.{1,2}\/[^'"]+)['"]/gm
    const dynamic = /\bimport\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g
    const urls = /new URL\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*,\s*import\.meta\.url\s*\)/g
    // bin/sssb.js loads every command by `import()`, and only check-gitleaks's is the job's: scanFiles adds that one
    const patterns = file === 'packages/tools/bin/sssb.js' ? [statics, bare, urls] : [statics, bare, dynamic, urls]
    for (const pattern of patterns) {
        for (const match of text.matchAll(pattern)) {
            found.add(path.posix.join(path.posix.dirname(file), match[1] ?? ''))
        }
    }
    return [...found]
}

/**
 * The commands the job's scripts may run, by the word that starts each: a new one (`python3`, `make`, a script run as
 * `./scripts/x.sh`) fails here until it is added, so what it reads is decided in review rather than missed. `./gitleaks`
 * is the binary the job downloads and checks against its pinned hash, not a file of the checkout.
 */
const KNOWN_COMMANDS = new Set(['[', 'bash', 'curl', 'echo', 'node', 'rm', 'sha256sum', 'tar', './gitleaks'])

/** The words that start each command of a `run` script: after a separator, a `$(`, and leading assignments or keywords. */
function commandHeads(run: string): string[] {
    return run
        .split(/\n|;|&&|\|\||\||\$\(/)
        .map((command) =>
            command
                .trim()
                .split(/\s+/)
                .filter((word) => word !== '' && !/^(?:if|then|else|elif|fi|!|\{|\}|\)|[A-Za-z_]\w*=\S*)$/.test(word)),
        )
        .flatMap((words) => (words[0] === undefined ? [] : [words[0]]))
}

/** Every word of a `run` script that names a file in the repository (`scripts/x.mjs`, `./scripts/y.sh`, `.gitleaks.toml`). */
function namedFiles(run: string): string[] {
    return run
        .split(/[\s;|&(){}<>"'=]+/)
        .map((word) => word.replace(/^\.\//, ''))
        .filter((word) => /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/.test(word) && word !== '.' && word !== '..')
        .filter((word) => existsSync(path.join(ROOT, word)) && statSync(path.join(ROOT, word)).isFile())
}

/** Every file the job runs or reads from the checkout. */
function scanFiles(): string[] {
    const steps = jobSteps()
    const runs = steps.runs.join('\n')
    const unknown = commandHeads(runs).filter((head) => !KNOWN_COMMANDS.has(head))
    if (unknown.length > 0)
        throw new Error(`the secret-scan job runs commands this test does not know: ${unknown.join(', ')}`)
    const entries = new Set<string>([WORKFLOW, CONFIG_FILE, CASES_FILE, ...steps.inputFiles, ...namedFiles(runs)])
    // `sssb check-gitleaks` loads its command module lazily, by the entry bin/sssb.js keeps for it
    if (runs.includes('packages/tools/bin/sssb.js check-gitleaks')) {
        const bin = readFileSync(path.join(ROOT, 'packages/tools/bin/sssb.js'), 'utf8')
        const command =
            /'check-gitleaks':\s*\{\s*load:\s*\(\)\s*=>\s*import\('(\.\.\/src\/commands\/[a-z-]+\.js)'\)/.exec(bin)?.[1]
        if (command === undefined) throw new Error('bin/sssb.js no longer loads check-gitleaks as this test reads it')
        entries.add(path.posix.join('packages/tools/bin', command))
    }
    const all = new Set<string>()
    const queue = [...entries]
    while (queue.length > 0) {
        const file = queue.pop() ?? ''
        if (all.has(file)) continue
        all.add(file)
        if (/\.(?:js|mjs)$/.test(file)) queue.push(...reaches(file))
    }
    return [...all].sort()
}

describe("the secret-scan job's own files", () => {
    it('are each one the job runs or reads, every module check-gitleaks loads among them', () => {
        const files = scanFiles()
        for (const file of files) expect(existsSync(path.join(ROOT, file)), file).toBe(true)
        // the list is derived, so a reading that found nothing would pass the next test vacuously
        expect(files).toEqual(
            expect.arrayContaining([
                '.github/scripts/secret-scan-range.sh',
                '.github/workflows/checks.yml',
                '.gitleaks-probe.json',
                '.gitleaks.toml',
                '.nvmrc',
                'packages/tools/bin/sssb.js',
                'packages/tools/src/app.js',
                'packages/tools/src/commands/check-gitleaks.js',
                'packages/tools/src/defaults.gitleaks.toml',
                'packages/tools/src/gitleaks-check.js',
                'packages/tools/src/gitleaks-defaults.js',
                'packages/tools/src/gitleaks-utf16.js',
                'scripts/gitleaks-defaults.mjs',
            ]),
        )
    })

    it("each have the workflow's own code owners, so a pull request cannot change one unreviewed", () => {
        const entries = codeowners(readFileSync(path.join(ROOT, 'CODEOWNERS'), 'utf8'))
        const owners = ownersOf(entries, WORKFLOW)
        expect(owners).not.toEqual([])
        // the same owners, not merely some: a later entry naming another owner would hand one of them to its review
        const otherwise = scanFiles().filter((file) => ownersOf(entries, file).join(' ') !== owners.join(' '))
        expect(otherwise).toEqual([])
        // and CODEOWNERS itself, which a pull request could otherwise narrow for the ones after it
        expect(ownersOf(entries, 'CODEOWNERS')).toEqual(owners)
        // GitHub reads the first of .github/CODEOWNERS, CODEOWNERS and docs/CODEOWNERS, so one added ahead of the root's
        // would silently replace it; one behind it is never read, and only misleads
        for (const other of ['.github/CODEOWNERS', 'docs/CODEOWNERS'])
            expect(existsSync(path.join(ROOT, other)), other).toBe(false)
    })

    it('reads CODEOWNERS as GitHub does for the forms it uses', () => {
        const entries = codeowners(['/a/ @x', '/b.ts @y', '/c/*.js @z', '/d/ @w', '/d/e.ts', '# /f/ @v'].join('\n'))
        expect(ownersOf(entries, 'a/deep/file.ts')).toEqual(['@x'])
        expect(ownersOf(entries, 'b.ts')).toEqual(['@y'])
        expect(ownersOf(entries, 'b.tsx')).toEqual([])
        expect(ownersOf(entries, 'c/one.js')).toEqual(['@z'])
        expect(ownersOf(entries, 'c/sub/one.js')).toEqual([])
        expect(ownersOf(entries, 'd/e.ts')).toEqual([])
        expect(ownersOf(entries, 'f/g.ts')).toEqual([])
        expect(ownersOf(entries, 'xa/b.ts')).toEqual([])
        expect(() => codeowners('*.js @x')).toThrow(/cannot read/)
        expect(() => codeowners('/a/**/b @x')).toThrow(/cannot read/)
    })

    it('reads the commands of a run script, and the repository files it names however they are run', () => {
        const run = [
            'tarball="$RUNNER_TEMP/x"',
            'if ! { [ -f "$tarball" ] && echo ok | sha256sum -c -; }; then',
            '    rm -f "$tarball"',
            'fi',
            'range=$(bash .github/scripts/secret-scan-range.sh)',
            'node --no-warnings scripts/gitleaks-defaults.mjs ./gitleaks --check',
            'python3 scripts/x.py; ./scripts/y.sh',
        ].join('\n')
        expect(commandHeads(run)).toEqual(['[', 'echo', 'sha256sum', 'rm', 'bash', 'node', 'python3', './scripts/y.sh'])
        expect(namedFiles(run)).toEqual(['.github/scripts/secret-scan-range.sh', 'scripts/gitleaks-defaults.mjs'])
    })
})
