// @ts-check
// A copy of a Next standalone tree with no symbolic links in it, in which Node resolves every package as it does in the
// original: what `sssb package-server` puts in the server's zip.
//
// WHY NOT JUST FOLLOW THE LINKS. Under pnpm's isolated linker a package's real directory is
// `node_modules/.pnpm/<id>/node_modules/<name>`, and its dependencies are links beside it in that same directory. Node
// resolves a module from its REAL path, so `next`, reached through `apps/<app>/node_modules/next`, finds its own
// dependencies (`styled-jsx`, `@next/env`) beside its real directory. Copy what the link points at to where the link
// was (what `cp -RL`, or CDK's zip of a directory, does) and `next` is now at `apps/<app>/node_modules/next`, where
// none of its dependencies are: the server dies on its first `require` (measured on the starter's build, 2026-12-18:
// MODULE_NOT_FOUND from `next/dist/shared/lib/constants.js`), and every package reached by two links is copied twice
// (85 MB became 222 MB, against Lambda's 250 MB limit).
//
// WHAT THIS DOES INSTEAD. Each package directory is copied to a place, and with it come its needs: every package it
// could resolve from where it was, short of the tree's top levels (its pnpm siblings, what its own node_modules held,
// an enclosing package's or app's entries), nearest first. A need the walk up from the copy already resolves to the
// same package is met; one the walk resolves to nothing is placed at the top-level node_modules, where every later user
// finds it too; one the walk resolves to another package is placed beside the copy, ahead of it. So a package used by
// many is copied once, at the top (unless another version took the top first), and a second version is nested under
// whatever needs it, as npm's hoisted layout does. The tree's top levels, its own top-level entries and then pnpm's hoisting directory
// (`node_modules/.pnpm/node_modules`, which serves dependencies a package uses without declaring them), go to the top
// first. The costs fall on names a package resolves without having them in its context: one that resolved to nothing
// may now find a package placed at the top for another (an optional `require` that found nothing finds it), and one it
// used undeclared may now resolve to another version (the top-level entry where pnpm's hoisting directory held
// another, or the one its new neighbours depend on).
//
// A `.env` or `.env.*` file (one Next copied into the standalone tree from the app, say) is left out, wherever it is:
// the server's environment is the Lambda's, which the deployment supplies, and a file of secrets has no place in the zip.
//
// A link that points outside the standalone tree is refused: the server would have read it from the build machine,
// and it is not in the bundle. A link that points nowhere is dropped, as Node would find nothing there either.
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, statSync } from 'node:fs'
import path from 'node:path'

/** How deep a placement may be: a dependency cycle between two versions of each package would otherwise nest forever. */
const MAX_DEPTH = 96

/**
 * The name of a dotenv file: `.env`, or `.env.` and anything (`.env.local`, `.env.production`), in any letter case: on
 * a file system that ignores case (macOS's, Windows's) a file spelled `.Env.local` is the one Next's loader opens.
 */
export const DOTENV = /^\.env(?:\..*)?$/is

/** A refusal the command prints without a stack. */
export class MaterializeError extends Error {}

/**
 * @typedef {{ owner: string, name: string, target: string }} Need a package `name` that code in `owner` (a directory of
 * the copy) resolves, which must be the original package directory `target` (a real path)
 */

/**
 * Copies `source` (a standalone tree) to `dest`, which must not exist, with every link resolved as described above.
 * @param {string} source
 * @param {string} dest
 * @returns {{ files: number, packages: number }}
 */
export function materialize(source, dest) {
    const root = realpathSync(source)
    if (existsSync(dest)) throw new MaterializeError(`materialize: ${dest} already exists`)
    /** Where each package was placed in the copy (a `node_modules/<name>` directory) -> the original's real path. */
    const placements = new Map()
    /** @type {Set<string>} each owner's names already decided, `<owner>\0<name>` */
    const decided = new Set()
    /** @type {Map<number, Need[]>} needs, by the depth of their owner */
    const buckets = new Map()
    let files = 0

    /** @param {string} p */
    const depthOf = (p) => path.relative(dest, p).split(path.sep).filter(Boolean).length
    /** @param {Need} need */
    const want = (need) => {
        const depth = depthOf(need.owner)
        const bucket = buckets.get(depth)
        if (bucket) bucket.push(need)
        else buckets.set(depth, [need])
    }

    /**
     * The real path a link (or a real directory) stands for, inside the tree, or null for a link to nothing.
     * @param {string} at
     */
    const realOf = (at) => {
        let real
        try {
            real = realpathSync(at)
        } catch {
            return null
        }
        if (real !== root && !real.startsWith(root + path.sep)) {
            throw new MaterializeError(
                `${path.relative(root, at)} links to ${real}, outside the standalone build: the server would read it ` +
                    'from the machine that built it. Bundle that package, or make it a dependency Next traces.',
            )
        }
        return real
    }

    /**
     * The entries of a node_modules directory, by package name (a scope's members as `@scope/name`), dot entries
     * (`.bin`, `.pnpm`, `.modules.yaml`) left out.
     * @param {string} dir
     * @returns {[string, string][]}
     */
    const packagesIn = (dir) => {
        /** @type {[string, string][]} */
        const found = []
        for (const name of sorted(readdirSync(dir))) {
            if (name.startsWith('.')) continue
            const at = path.join(dir, name)
            if (name.startsWith('@') && !lstatSync(at).isSymbolicLink() && lstatSync(at).isDirectory()) {
                for (const member of sorted(readdirSync(at))) found.push([`${name}/${member}`, path.join(at, member)])
            } else found.push([name, at])
        }
        return found
    }

    /**
     * Copies the directory `from` to `to`, files and links resolved, and turns each node_modules directory in it into
     * needs of the directory that holds it.
     * @param {string} from
     * @param {string} to
     * @param {string[]} chain the real paths of the linked directories being copied, outermost first (a cycle stops)
     */
    const copyDir = (from, to, chain) => {
        mkdirSync(to, { recursive: true })
        for (const name of sorted(readdirSync(from))) {
            const at = path.join(from, name)
            const into = path.join(to, name)
            if (name === 'node_modules') {
                for (const [pkg, entry] of packagesIn(at)) {
                    const target = realOf(entry)
                    if (!target) continue
                    if (statSync(target).isDirectory()) want({ owner: to, name: pkg, target })
                    // A module that is a file of its own (`node_modules/x.js`) stays where it was.
                    else {
                        mkdirSync(path.dirname(path.join(into, pkg)), { recursive: true })
                        copyFile(target, path.join(into, pkg))
                    }
                }
                continue
            }
            const stat = lstatSync(at)
            if (stat.isSymbolicLink()) {
                const target = realOf(at)
                if (!target) continue
                if (statSync(target).isDirectory()) {
                    if (chain.includes(target)) continue
                    copyDir(target, into, [...chain, target])
                } else if (!DOTENV.test(name)) copyFile(target, into)
            } else if (stat.isDirectory()) copyDir(at, into, chain)
            else if (stat.isFile() && !DOTENV.test(name)) copyFile(at, into)
        }
    }

    /**
     * @param {string} from
     * @param {string} to
     */
    const copyFile = (from, to) => {
        copyFileSync(from, to)
        chmodSync(to, statSync(from).mode & 0o111 ? 0o755 : 0o644)
        files++
    }

    /**
     * The original package a name resolves to from `owner` in the copy so far, by Node's walk up the directories.
     * @param {string} owner
     * @param {string} name
     */
    const resolve = (owner, name) => {
        for (let dir = owner; ; dir = path.dirname(dir)) {
            if (path.basename(dir) !== 'node_modules') {
                const placed = placements.get(path.join(dir, 'node_modules', name))
                if (placed !== undefined) return placed
            }
            if (dir === dest || dir === path.dirname(dir)) return undefined
        }
    }

    /** The tree's own top levels, which the copy's top-level node_modules stands for. */
    const topLevels = [path.join(root, 'node_modules'), path.join(root, 'node_modules', '.pnpm', 'node_modules')]
    /**
     * Every package a package's directory could resolve from where it was, below the tree's top levels: for each name,
     * the nearest entry of the node_modules directories on its walk up (its own, its pnpm siblings', an enclosing
     * package's or app's). Placed with these as its needs, a package resolves the same names to the same packages
     * wherever it is put.
     * @param {string} target
     * @returns {[string, string][]}
     */
    const contextOf = (target) => {
        /** @type {[string, string][]} */
        const found = []
        // A name is what the nearest entry holds, the package itself included: a farther one is never reached.
        const seen = new Set()
        for (let dir = target; dir !== root && dir !== path.dirname(dir); dir = path.dirname(dir)) {
            if (path.basename(dir) === 'node_modules') continue
            const modules = path.join(dir, 'node_modules')
            if (topLevels.includes(modules) || !existsSync(modules)) continue
            for (const [name, entry] of packagesIn(modules)) {
                if (seen.has(name)) continue
                const real = realOf(entry)
                if (!real) continue
                seen.add(name)
                if (real !== target && statSync(real).isDirectory()) found.push([name, real])
            }
        }
        return found
    }

    copyDir(root, dest, [])
    // pnpm's hoisting directory, under the tree's own top-level entries: what a package uses without declaring it.
    const hoisted = path.join(root, 'node_modules', '.pnpm', 'node_modules')
    if (existsSync(hoisted)) {
        for (const [name, entry] of packagesIn(hoisted)) {
            const target = realOf(entry)
            if (target && statSync(target).isDirectory()) want({ owner: dest, name, target })
        }
    }

    for (;;) {
        const depth = Math.min(...buckets.keys())
        if (!Number.isFinite(depth)) break
        const needs = /** @type {Need[]} */ (buckets.get(depth))
        buckets.delete(depth)
        for (const { owner, name, target } of needs) {
            // The first need of a name in one directory wins, as the original's own entry comes before a sibling.
            const key = `${owner}\0${name}`
            if (decided.has(key)) continue
            decided.add(key)
            // At the top, where every later user of it finds it too, when the walk up from `owner` finds nothing by
            // that name (so nothing between them hides it); else beside its user, ahead of what the walk found. A top
            // placement changes no earlier decision: the name was placed nowhere, so whoever looked for it found nothing.
            const found = resolve(owner, name)
            if (found === target) continue
            const slot = path.join(found === undefined ? dest : owner, 'node_modules', name)
            if (depthOf(slot) > MAX_DEPTH) {
                throw new MaterializeError(
                    `${name} would be nested deeper than ${MAX_DEPTH} directories under ${path.relative(dest, owner)}: ` +
                        'two packages depend on different versions of each other in a cycle.',
                )
            }
            placements.set(slot, target)
            // What its own node_modules holds comes first (copyDir), then what lay above it (contextOf).
            copyDir(target, slot, [target])
            for (const [needed, real] of contextOf(target)) want({ owner: slot, name: needed, target: real })
        }
    }
    return { files, packages: placements.size }
}

/**
 * Names in a stable order, whatever the file system lists them in.
 * @param {string[]} names
 */
function sorted(names) {
    return [...names].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
}
