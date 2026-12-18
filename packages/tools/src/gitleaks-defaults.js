// @ts-check
// The secret scan's second pass, `sssb check-gitleaks <gitleaks> --range <range>` (safeinsights/sssb#902): the scan's
// config extends gitleaks' default rules, and with them its default path allowlist, which skips every file under
// `node_modules/`, every lockfile (`pnpm-lock.yaml`, `package-lock.json`), images, fonts, `.pdf`, `.bin` and more, some of
// its patterns unanchored (`src/node_modules/x.ts`, `src/gitleaks.toml.ts`), and no shape of the workspace's own config
// can turn that off. So this pass runs the same `gitleaks git` over the same range with gitleaks' default config as
// shipped beside it (`defaults.gitleaks.toml`, the default rules without that path list, written by SSSB's
// `scripts/gitleaks-defaults.mjs` from the pinned gitleaks binary) and the workspace's own allowlist entries, which the
// shape check has already held to a value and a rule each. A finding fails the job, naming the rule, file and commit,
// never the value.
//
// Its canary is a made-up Stripe-shaped value planted in `pnpm-lock.yaml`, which the default path allowlist skips: under
// this config it must be reported, so a config that still skips that path (a vendored file that kept the list, a
// workspace entry that reintroduced it) fails the pass. Node's own modules only, as the rest of the command.
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { canaryCase, CheckError, plant } from './gitleaks-check.js'
import { SCAN_LOG_OPTIONS } from './gitleaks-utf16.js'

/**
 * Where the canary is planted: one path of each kind gitleaks' default path allowlist skips (a lockfile, a dependency
 * directory, an image, a Go checksum file, a binary), each of which the second pass's config must report.
 */
const CANARY_PATHS = ['pnpm-lock.yaml', 'node_modules/pkg/index.js', 'logo.png', 'go.sum', 'data.bin']

/** gitleaks' default config without its global path allowlist, as shipped with this package. */
export const DEFAULTS_FILE = fileURLToPath(new URL('./defaults.gitleaks.toml', import.meta.url))

/**
 * The second pass's config: the shipped defaults, one entry that skips the workspace's own `.gitleaks.toml` at its root
 * (the allowlist's regexes are the values it allows, escaped, which a rule such as `private-key` matches again; the
 * default path allowlist skipped that file, and a `gitleaks.toml` anywhere, so the scan never read it either), then the
 * workspace's own `[[allowlists]]` entries (its `[extend]` table, which would bring the default path allowlist back, is
 * left out).
 *
 * @param {string} workspaceConfig the workspace's `.gitleaks.toml`, already held to its shape
 * @param {string} [defaults] the shipped defaults' text
 * @returns {string}
 */
export function defaultsFreeConfig(workspaceConfig, defaults = readFileSync(DEFAULTS_FILE, 'utf8')) {
    const own = workspaceConfig
        .split('\n')
        .filter((line) => line.trim() !== '[extend]' && !/^\s*useDefault\s*=/.test(line))
        .join('\n')
    const config = `[[allowlists]]\ndescription = "the workspace's own .gitleaks.toml, whose regexes are the values it allows"\npaths = ['''^\\.gitleaks\\.toml$''']`
    return `${defaults.trimEnd()}\n\n${config}\n\n# The workspace's own entries (.gitleaks.toml)\n${own.trim()}\n`
}

/**
 * Runs gitleaks and returns its findings' rule, file and commit.
 *
 * @param {string} gitleaks
 * @param {string[]} args
 * @param {string} cwd
 * @param {string} report
 * @param {boolean} [redact] false only where the caller compares the values, which it never prints
 * @returns {{ rule: string, file: string, commit: string, secret: string }[]}
 */
function findings(gitleaks, args, cwd, report, redact = true) {
    rmSync(report, { force: true })
    const all = [
        ...args,
        '--no-banner',
        ...(redact ? ['--redact'] : []),
        '--ignore-gitleaks-allow',
        '--report-format',
        'json',
    ]
    all.push('--report-path', report, '--exit-code', '0')
    const result = spawnSync(gitleaks, all, { cwd, encoding: 'utf8' })
    if (result.status !== 0) {
        throw new CheckError(`gitleaks exited ${result.status ?? result.signal} in the second pass: ${result.stderr}`)
    }
    /** @type {unknown} */
    let parsed
    try {
        parsed = JSON.parse(readFileSync(report, 'utf8'))
    } catch (error) {
        throw new CheckError(`gitleaks wrote no report it can read: ${/** @type {Error} */ (error).message}`)
    }
    if (!Array.isArray(parsed)) throw new CheckError('gitleaks wrote a report that is not a list of findings')
    return parsed.map((f) => ({
        rule: typeof f?.RuleID === 'string' ? f.RuleID : 'a rule',
        file: typeof f?.File === 'string' ? f.File : '',
        commit: typeof f?.Commit === 'string' ? f.Commit : '',
        secret: typeof f?.Secret === 'string' ? f.Secret : '',
    }))
}

/**
 * What the default path allowlist hides in the range, one line each; empty when nothing. Also the pass's canary: a
 * value in `pnpm-lock.yaml` that the config must report.
 *
 * @param {{ gitleaks: string, workspaceConfig: string, root: string, range: string, workDir: string, defaults?: string }} options
 *   `defaults`: the shipped defaults' text, read from DEFAULTS_FILE unless given (a test gives a broken one)
 * @returns {{ problems: string[], config: string }} `config`: the second pass's config file, for the wide-text pass
 */
export function defaultsFreeProblems({ gitleaks, workspaceConfig, root, range, workDir, defaults }) {
    mkdirSync(workDir, { recursive: true })
    const config = path.join(workDir, 'defaults-free.toml')
    writeFileSync(config, defaultsFreeConfig(workspaceConfig, defaults))
    const problems = []

    const canary = canaryCase()
    const canaryDir = path.join(workDir, 'defaults-free-canary')
    rmSync(canaryDir, { recursive: true, force: true })
    for (const file of CANARY_PATHS) {
        mkdirSync(path.dirname(path.join(canaryDir, file)), { recursive: true })
        writeFileSync(path.join(canaryDir, file), `${plant(canary, canary.allowed)}\n`)
    }
    const planted = findings(gitleaks, ['dir', '.', '--config', config], canaryDir, path.join(workDir, 'canary.json'))
    for (const file of CANARY_PATHS) {
        if (!planted.some((f) => f.rule === canary.rule && f.file.replace(/^\.\//, '') === file)) {
            problems.push(
                `the second pass’s canary (a stripe-access-token value made up for this run) in ${file} is NOT ` +
                    'reported, so its config still skips a path gitleaks’ default rules skip',
            )
        }
    }

    const logOptions = [...SCAN_LOG_OPTIONS, range].join(' ')
    const report = path.join(workDir, 'defaults-free.json')
    // In SSSB's own checkout the shipped defaults are committed too, and some of their rules' patterns are matched by the
    // rules themselves (`aws-amazon-bedrock-api-key-short-lived` is a fixed key prefix). A finding in that file is
    // dropped only when what it matched is text of the shipped file, which CI holds byte for byte to the pinned binary's
    // (scripts/gitleaks-defaults.mjs --check): a value added there and removed again is still read. This run keeps the
    // values (no `--redact`) to compare them, in a report deleted with the scratch directory; none is ever printed.
    const relative = path.relative(root, DEFAULTS_FILE).split(path.sep).join('/')
    const shippedAt = relative.startsWith('..') || path.isAbsolute(relative) ? undefined : relative
    const shippedText = shippedAt === undefined ? '' : readFileSync(DEFAULTS_FILE, 'utf8')
    const git = findings(gitleaks, ['git', '--config', config, `--log-opts=${logOptions}`], root, report, false)
    rmSync(report, { force: true })
    for (const f of git) {
        if (shippedAt !== undefined && f.file === shippedAt && f.secret !== '' && shippedText.includes(f.secret))
            continue
        problems.push(
            `${f.rule} in ${JSON.stringify(f.file)} at ${f.commit.slice(0, 12)}: found by the second pass, gitleaks’ ` +
                'default rules with no default path allowlist',
        )
    }
    return { problems, config }
}
