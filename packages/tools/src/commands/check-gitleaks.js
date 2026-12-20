// @ts-check
// `sssb check-gitleaks`: fails unless the workspace's `.gitleaks.toml` skips exactly the values it names and nothing
// beside them, and no `.gitleaksignore` skips findings past it (safeinsights/sssb#817, #827). A workspace's
// `secret-scan` job runs it after the scan, with the gitleaks binary the job has just checked and unpacked:
//
//   sssb check-gitleaks <gitleaks binary> [--range <range>] [--root <dir>]
//   sssb check-gitleaks --no-scan [--root <dir>]
//
// `--range` (the scan's own, `HEAD` or `<commit id>..<commit id>`) adds two passes over the range: the second pass
// (`../gitleaks-defaults.js`), which reads it with gitleaks' default rules but without their default path allowlist,
// and the wide-text pass (`../gitleaks-utf16.js`), in which text the range's commits add as UTF-16 or UTF-32, which
// the scan cannot read, is pulled out and read by gitleaks under the same config.
//
// The config is `<root>/.gitleaks.toml`, its cases `<root>/.gitleaks-probe.json` (`../gitleaks-check.js` says what
// each holds and what is checked). `--no-scan` checks the shapes and the ignore file alone, for a machine with no
// gitleaks: a `secret-scan` job never passes it (pack and consume does, having no binary). Exit 0 when every check
// passes, 1 when one fails (one line per problem) or the arguments are wrong, 2 when the config cannot be read, gitleaks
// cannot be run or its report cannot be read; the shape problems are printed first, so a config gitleaks cannot load
// still says what to fix.
//
// Node's own modules only (and `../app.js` and the `../gitleaks-*.js` modules, which are too), so SSSB's CI runs it from the
// source tree with nothing installed.
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { takeFlag, takeOption, UsageError, workspaceRootOf } from '../app.js'
import {
    allowlistProblems,
    canaryCase,
    casesFileProblems,
    CASES_FILE,
    CheckError,
    CONFIG_FILE,
    controlProblems,
    ignoreFileProblems,
    readCases,
    runProbe,
} from '../gitleaks-check.js'
import { defaultsFreeProblems } from '../gitleaks-defaults.js'
import { wideTextProblems } from '../gitleaks-utf16.js'

const USAGE =
    'usage: sssb check-gitleaks <gitleaks binary> [--range <range>] [--root <dir>], or sssb check-gitleaks --no-scan [--root <dir>]'

/**
 * @param {string[]} args
 * @param {{ log?: (line: string) => void, cwd?: string }} [io]
 * @returns {Promise<number>}
 */
export async function run(args, io = {}) {
    const log = io.log ?? ((line) => process.stdout.write(`${line}\n`))
    const cwd = io.cwd ?? process.cwd()
    const rest = [...args]
    const noScan = takeFlag(rest, '--no-scan')
    const rootOption = takeOption(rest, '--root')
    const range = takeOption(rest, '--range')
    const [binary, ...extra] = rest
    if (extra.length > 0 || (binary !== undefined && binary.startsWith('-'))) {
        throw new UsageError(`sssb check-gitleaks: unexpected argument ${extra[0] ?? binary} (${USAGE})`)
    }
    if (noScan === (binary !== undefined)) throw new UsageError(`sssb check-gitleaks: ${USAGE}`)
    // What the range script prints, and nothing else: a token git could read as an option (`--output=…`) never reaches it.
    if (
        range !== undefined &&
        (noScan || !/^(HEAD|[0-9a-f]{40}(?:[0-9a-f]{24})?\.\.[0-9a-f]{40}(?:[0-9a-f]{24})?)$/.test(range))
    ) {
        throw new UsageError(
            `sssb check-gitleaks: --range is HEAD or <commit id>..<commit id>, with gitleaks (${USAGE})`,
        )
    }
    // A path is resolved here, since gitleaks runs in a scratch directory; a bare name is looked up on the PATH.
    const gitleaks = binary === undefined || !binary.includes('/') ? binary : path.resolve(cwd, binary)
    const root = rootOption === undefined ? workspaceRootOf(cwd) : path.resolve(cwd, rootOption)

    const configPath = path.join(root, CONFIG_FILE)
    let text
    try {
        text = readFileSync(configPath, 'utf8')
    } catch (error) {
        log(`check-gitleaks: cannot read ${configPath}: ${/** @type {Error} */ (error).message}`)
        return 2
    }
    const casesPath = path.join(root, CASES_FILE)
    const casesText = existsSync(casesPath) ? readFileSync(casesPath, 'utf8') : undefined
    const read = readCases(casesText)
    const shape = [...read.problems, ...allowlistProblems(text, read.cases), ...ignoreFileProblems(root)]
    for (const problem of shape) log(`check-gitleaks: ${problem}`)
    if (gitleaks === undefined) {
        if (shape.length > 0) return 1
        log(
            `check-gitleaks: ${CONFIG_FILE}, ${CASES_FILE} and the root pass the shape checks (--no-scan: gitleaks not run)`,
        )
        return 0
    }

    const workDir = mkdtempSync(path.join(os.tmpdir(), 'sssb-check-gitleaks-'))
    try {
        const canary = canaryCase()
        const problems = [
            ...runProbe({
                gitleaks,
                config: configPath,
                workDir: path.join(workDir, 'probe'),
                cases: read.cases,
                canary,
            }),
            ...controlProblems({ gitleaks, text, workDir, cases: read.cases, canary }),
            ...casesFileProblems({ gitleaks, config: configPath, workDir, text: casesText }),
        ]
        // With the scan's range: the second pass, with gitleaks' default rules but not its default path allowlist,
        // and the wide-text pass, under the same config, so wide text in a path the scan skips is read too.
        const second =
            range === undefined
                ? undefined
                : defaultsFreeProblems({
                      gitleaks,
                      workspaceConfig: text,
                      root,
                      range,
                      workDir: path.join(workDir, 'second'),
                  })
        const wide =
            range === undefined || second === undefined
                ? undefined
                : await wideTextProblems({
                      gitleaks,
                      config: second.config,
                      root,
                      range,
                      workDir: path.join(workDir, 'range'),
                  })
        problems.push(...(second?.problems ?? []), ...(wide?.problems ?? []))
        for (const problem of problems) log(`check-gitleaks: ${problem}`)
        if (shape.length > 0 || problems.length > 0) return 1
        log(
            `check-gitleaks: the canary is reported, ${read.cases.length} allowlisted value(s) pass, a near-miss of ` +
                'each is reported, and a config that skips every file is seen to' +
                (wide
                    ? '; with the default path allowlist set aside, its canary is reported and the range holds no ' +
                      `finding; the wide-text canary is reported, and the wide text of the range's ${wide.files} ` +
                      'file(s) holds no finding'
                    : ''),
        )
        return 0
    } catch (error) {
        if (!(error instanceof CheckError)) throw error
        log(`check-gitleaks: ${error.message}`)
        return 2
    } finally {
        rmSync(workDir, { recursive: true, force: true })
    }
}
