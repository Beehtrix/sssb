// @ts-check
// `sssb guide [--app <dir>] [--out <file>] [--check]`: copies the app guide that @sssb/kit ships (the rules an app author follows:
// the seam, vendor SDKs, getDb, i18n, router-agnostic screens, hermetic dev) into the repository, with a hash of its
// content stamped in a header line. The adopter's own CLAUDE.md imports that copy with Claude Code's `@path` import.
//
// THE TRUST DECISION (ADR-0014 part 9): agent instructions steer every agent working in the repository, so a change
// to them must arrive as a reviewable diff in the adopter's own PR, never silently through node_modules. `--check`
// (and, from P5, `sssb doctor`) fails when the stamped hash differs from the installed guide's, so an upgrade is not
// finished until the copy is refreshed and the change sits in the adopter's diff. The hash, not the bytes, is
// compared, so the adopter's formatter cannot make the copy look stale.
//
// The guide is the framework's published subpath `@sssb/kit/guide.md`, resolved from the app's directory through the
// shared resolver (rule 4). The framework starts shipping it at ADR-0014's P7; before that this command says so.
//
// THE TOPICS (safeinsights/sssb#846): the guide is a short core, always loaded, and topic files read on demand, which the
// kit ships beside it (`guide/<topic>.md` next to `guide.md`). They are copied beside the core's copy, into the
// directory named as the copy without `.md` (`.claude/sssb-guide/<topic>.md`), each under the same stamp: one hash of
// the whole set, so one stale file makes the set stale. A kit that ships no topics hashes as the core alone did.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { readJson, takeAppDir, takeFlag, takeOption, UsageError, workspaceApps, workspaceRootOf } from '../app.js'
import { kitDirOf, resolveAppsKit } from '../kit.js'

const STAMP = /^<!-- sssb-guide sha256:([0-9a-f]{64}) /

/**
 * The hash of a guide and its topics, as the stamp carries it: the core's bytes, then each topic's name and bytes in
 * name order. With no topics, the hash of the core alone. `@sssb/create` computes the same (packages/create/src/generate.js).
 * @param {Buffer} core
 * @param {{ name: string, body: Buffer }[]} topics
 */
function guideSetHash(core, topics) {
    const hash = createHash('sha256').update(core)
    for (const topic of topics) hash.update(`\n<!-- sssb-guide topic ${topic.name} -->\n`).update(topic.body)
    return hash.digest('hex')
}

/**
 * The topic files the kit ships beside its guide (`guide/*.md` next to `guide.md`), in name order.
 * @param {string} guidePath
 * @returns {{ name: string, body: Buffer }[]}
 */
function guideTopics(guidePath) {
    const dir = path.join(path.dirname(guidePath), 'guide')
    if (!existsSync(dir)) return []
    return readdirSync(dir)
        .filter((name) => name.endsWith('.md'))
        .sort()
        .map((name) => ({ name, body: readFileSync(path.join(dir, name)) }))
}

/**
 * The app whose kit's guide is copied. The copy is the workspace's, so the command has to work where people type it,
 * the root, as `sssb doctor` does: with no `--app`, a working directory that resolves `@sssb/kit` is the app, and a
 * workspace root that does not (a generated workspace's root takes no framework) uses the workspace's first app
 * (`sssb.apps`, else `apps/*`).
 * @param {string[]} args
 * @param {string} [cwd]
 * @returns {string}
 */
function guideApp(args, cwd = process.cwd()) {
    if (args.includes('--app')) return takeAppDir(args, cwd)
    const here = path.resolve(cwd)
    const isRoot = existsSync(path.join(here, 'pnpm-workspace.yaml')) && existsSync(path.join(here, 'package.json'))
    if (isRoot && !resolvesKit(here)) {
        const apps = workspaceApps(here)
        if (apps.length === 0) {
            throw new UsageError(
                `sssb guide: ${here} is a workspace root that takes no @sssb/kit and has no apps (\`sssb.apps\` in its ` +
                    'package.json, or apps/<name>): pass --app <dir>',
            )
        }
        console.log(`sssb guide: no --app, and ${here} takes no @sssb/kit: using the guide of ${apps[0]}'s kit`)
        return path.resolve(here, /** @type {string} */ (apps[0]))
    }
    // Anything else: the app is the working directory, and kitDirOf's refusal says to name one with --app.
    return takeAppDir(args, cwd)
}

/** @param {string} dir */
function resolvesKit(dir) {
    try {
        kitDirOf(dir)
        return true
    } catch {
        return false
    }
}

/** @param {string[]} args */
export async function run(args) {
    const appDir = guideApp(args)
    const check = takeFlag(args, '--check')
    const out = takeOption(args, '--out')
    if (args.length > 0) throw new UsageError('usage: sssb guide [--app <dir>] [--out <file>] [--check]')
    const target = path.resolve(out ?? path.join(workspaceRootOf(appDir), '.claude', 'sssb-guide.md'))
    // The topics go in the directory named as the copy without `.md`, so the copy must be named so.
    if (!target.endsWith('.md')) throw new UsageError(`sssb guide: --out must name a .md file (${target})`)

    const kitDir = kitDirOf(appDir)
    const version = readJson(path.join(kitDir, 'package.json')).version
    let guide
    try {
        guide = resolveAppsKit(appDir, 'guide.md')
    } catch (error) {
        throw new UsageError(
            `sssb guide: the @sssb/kit ${version} this app installs ships no app guide (\`@sssb/kit/guide.md\`); ` +
                `upgrade @sssb/kit to a release that ships it (${error instanceof Error ? error.message : String(error)})`,
        )
    }
    const body = readFileSync(guide)
    const topics = guideTopics(guide)
    const hash = guideSetHash(body, topics)
    const topicDir = target.replace(/\.md$/, '')
    /** @param {string} file */
    const stampOf = (file) => (existsSync(file) ? STAMP.exec(readFileSync(file, 'utf8'))?.[1] : undefined)

    if (check) {
        const stamped = stampOf(target)
        const names = new Set(topics.map((topic) => topic.name))
        const staleTopics = [
            ...topics.filter((topic) => stampOf(path.join(topicDir, topic.name)) !== hash).map((topic) => topic.name),
            // A stamped topic the kit no longer ships (restored by a merge, say) still steers agents: it is stale too.
            ...(existsSync(topicDir) ? readdirSync(topicDir) : []).filter(
                (name) => name.endsWith('.md') && !names.has(name) && stampOf(path.join(topicDir, name)) !== undefined,
            ),
        ]
        if (stamped === hash && staleTopics.length === 0) {
            console.log(`sssb guide: ${path.relative(process.cwd(), target)} matches @sssb/kit ${version}'s guide`)
            return 0
        }
        if (stamped === hash) {
            console.error(
                `sssb guide: the guide's topic files beside ${target} are missing or stale ` +
                    `(${staleTopics.join(', ')}). Run \`pnpm exec sssb guide\` and commit them.`,
            )
            return 1
        }
        console.error(
            stamped === undefined
                ? `sssb guide: ${target} is missing or carries no stamp. Run \`pnpm exec sssb guide\` and commit the copy.`
                : `sssb guide: ${target} was copied from a different guide than @sssb/kit ${version} ships. Run ` +
                      '`pnpm exec sssb guide`, review the diff, and commit it with the upgrade.',
        )
        return 1
    }
    const stamp =
        `<!-- sssb-guide sha256:${hash} (copied from @sssb/kit ${version} by \`sssb guide\`: edit nothing here; ` +
        'rerun it after an upgrade and review the diff) -->\n\n'
    mkdirSync(path.dirname(target), { recursive: true })
    writeFileSync(target, stamp + body.toString('utf8'))
    // The topics: each under the same stamp, and a stamped topic the kit no longer ships taken away.
    if (topics.length > 0 || existsSync(topicDir)) {
        mkdirSync(topicDir, { recursive: true })
        const names = new Set(topics.map((topic) => topic.name))
        for (const name of readdirSync(topicDir))
            if (name.endsWith('.md') && !names.has(name) && stampOf(path.join(topicDir, name)) !== undefined)
                rmSync(path.join(topicDir, name))
        for (const topic of topics) writeFileSync(path.join(topicDir, topic.name), stamp + topic.body.toString('utf8'))
    }
    const also =
        topics.length > 0 ? ` and its ${topics.length} topics (${path.relative(process.cwd(), topicDir)}/)` : ''
    console.log(`sssb guide: wrote ${path.relative(process.cwd(), target)}${also} from @sssb/kit ${version}`)
    return 0
}
