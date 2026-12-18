#!/usr/bin/env node
// Writes `packages/tools/src/defaults.gitleaks.toml`, gitleaks' own default config without its global path allowlist,
// which `sssb check-gitleaks --range` scans with as a second pass (safeinsights/sssb#902):
//
//   node scripts/gitleaks-defaults.mjs <gitleaks binary>          write the file from the binary's embedded config
//   node scripts/gitleaks-defaults.mjs <gitleaks binary> --check  exit 1 unless the file is what it would write
//
// Run it with the gitleaks version `.github/workflows/checks.yml` pins whenever that pin moves: the version is read from
// the binary and written into the file's header, and `tests/tooling/gitleaks-defaults.test.ts` fails a header that
// names another version than the pin. gitleaks compiles its default config (`config/gitleaks.toml` in its repository)
// into the binary as text, so the binary the workflow already digest-checks is the source, and nothing is downloaded.
//
// What changes from gitleaks' text: the global `[allowlist]` table becomes `[[allowlists]]` (gitleaks refuses the older
// form beside a workspace's own `[[allowlists]]` entries), and its `paths` list is dropped. Everything else stays: the
// rules, their own allowlists, and the global `regexes` and `stopwords`. gitleaks is MIT-licensed; its notice heads the
// file, as the licence asks of a copy.
//
// DEPENDENCY-FREE: plain Node.
import { spawnSync } from 'node:child_process'
import { readFileSync, realpathSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const TARGET = path.join(ROOT, 'packages/tools/src/defaults.gitleaks.toml')

/** gitleaks' licence, as its repository's LICENSE file holds it (MIT). */
export const GITLEAKS_LICENSE = `MIT License

Copyright (c) 2019 Zachary Rice

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`

const START = '# This file has been auto-generated. Do not edit manually.'

/**
 * gitleaks' default config as the binary embeds it: from its first comment line to the first byte that is not text
 * (Go lays its string data out back to back, and the config is followed by binary data).
 *
 * @param {Buffer} binary
 * @returns {string}
 */
export function embeddedConfig(binary) {
    const start = binary.indexOf(START)
    if (start < 0) throw new Error(`no embedded default config (no "${START}")`)
    let end = start
    while (end < binary.length) {
        const byte = /** @type {number} */ (binary[end])
        if (byte < 0x09 || (byte > 0x0d && byte < 0x20) || byte === 0x7f) break
        end++
    }
    const text = binary.subarray(start, end).toString('utf8')
    if (!text.includes('title = "gitleaks config"') || !/\n\[\[rules\]\]\n/.test(text)) {
        throw new Error('the embedded default config is not where it was expected')
    }
    return text
}

/**
 * The vendored file for `config` (gitleaks' default config) of gitleaks `version`.
 *
 * @param {string} config
 * @param {string} version
 * @returns {string}
 */
export function render(config, version) {
    const header = /^\[allowlist\]\n/m
    const found = header.exec(config)
    if (!found) throw new Error('no global [allowlist] table in the default config')
    const rest = config.slice(found.index + found[0].length)
    const paths = /^paths = \[\n(?:[^\n]*\n)*?\]\n/m.exec(rest)
    const nextTable = rest.search(/^\[/m)
    if (!paths || (nextTable >= 0 && paths.index > nextTable))
        throw new Error('no paths list in the global [allowlist]')
    const body = `${config.slice(0, found.index)}[[allowlists]]\n${rest.slice(0, paths.index)}${rest.slice(paths.index + paths[0].length)}`
    const notice = GITLEAKS_LICENSE.split('\n')
        .map((line) => (line === '' ? '#' : `# ${line}`))
        .join('\n')
    return `# gitleaks ${version}'s default config, without its global path allowlist: the second pass of \`sssb check-gitleaks
# --range\` (safeinsights/sssb#902). Written by scripts/gitleaks-defaults.mjs from the gitleaks binary's embedded
# config; do not edit it by hand. Changed from gitleaks' text: the global \`[allowlist]\` is \`[[allowlists]]\`, and its
# \`paths\` list is gone; everything else is gitleaks' own.
#
# From https://github.com/gitleaks/gitleaks (config/gitleaks.toml, v${version}), under its licence:
#
${notice}

${body.trimEnd()}
`
}

/** @param {string} gitleaks @returns {string} */
export function binaryVersion(gitleaks) {
    const result = spawnSync(gitleaks, ['version'], { encoding: 'utf8' })
    if (result.status !== 0) throw new Error(`${gitleaks} version exited ${result.status}: ${result.stderr}`)
    return result.stdout.trim().replace(/^v/, '')
}

/**
 * @param {string[]} argv
 * @returns {number}
 */
export function main(argv) {
    const [gitleaks, flag] = argv
    if (!gitleaks || (flag !== undefined && flag !== '--check')) {
        console.error('usage: node scripts/gitleaks-defaults.mjs <gitleaks binary> [--check]')
        return 2
    }
    const binaryPath = realpathSync(
        gitleaks.includes('/')
            ? gitleaks
            : spawnSync('which', [gitleaks], { encoding: 'utf8' }).stdout.trim() || gitleaks,
    )
    const text = render(embeddedConfig(readFileSync(binaryPath)), binaryVersion(binaryPath))
    if (flag === '--check') {
        const same = readFileSync(TARGET, 'utf8') === text
        console.error(
            same ? 'gitleaks-defaults: up to date' : `gitleaks-defaults: ${TARGET} is not what the binary gives`,
        )
        return same ? 0 : 1
    }
    writeFileSync(TARGET, text)
    console.error(`gitleaks-defaults: wrote ${path.relative(ROOT, TARGET)}`)
    return 0
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
    process.exitCode = main(process.argv.slice(2))
}
