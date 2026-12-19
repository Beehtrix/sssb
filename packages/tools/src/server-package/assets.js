// @ts-check
// The static files `sssb package-server` publishes (`public/` and `.next/static`), read through their links with a
// check on each: a link is followed only when what it stands for is inside the app's directory, and is then copied
// as the file or directory it stands for, never as a link (the bundle holds no links, and S3 has none to hold:
// ../commands/package-server.js, safeinsights/sssb#1017). A link that stands for something outside the app, or for
// nothing, or that loops back into a directory being read, is refused whole: skipping it would ship an artifact
// that differs from the tree the adopter saw, and the file it names would be the one that mattered.
import { copyFileSync, lstatSync, mkdirSync, readdirSync, realpathSync, statSync } from 'node:fs'
import path from 'node:path'

/** A refusal the command prints without a stack. */
export class AssetLinkError extends Error {}

/**
 * One file or directory to copy: where it goes under the destination, and the real path it is read from.
 * @typedef {{ rel: string, real: string, directory: boolean }} Asset
 */

/**
 * `real` (a real path) is `root` (a real path) or something under it. Compared exactly, not by letter case: the
 * native real path of a path is spelled as the disk spells it, so a sibling that differs by case is not inside.
 * @param {string} real
 * @param {string} root
 */
function inside(real, root) {
    return real === root || real.startsWith(root.endsWith(path.sep) ? root : root + path.sep)
}

/**
 * Every file and directory under `dir`, in a stable order (a directory before what it holds), with each link replaced
 * by what it stands for. Throws an `AssetLinkError` for a link that stands for anything outside `appRoot`.
 * @param {string} dir the directory to read (it may itself be a link)
 * @param {string} name what to call it in a message, relative to the app: `public`
 * @param {string} appRoot the app's directory, as a native real path
 * @returns {Asset[]}
 */
export function resolveAssets(dir, name, appRoot) {
    /** @type {Asset[]} */
    const found = []
    /** @param {string} at @param {string} rel @param {string} label @param {string[]} above real paths of the directories being read */
    const visit = (at, rel, label, above) => {
        const isLink = lstatSync(at).isSymbolicLink()
        let real = at
        if (isLink) {
            try {
                real = realpathSync.native(at)
            } catch {
                throw new AssetLinkError(`${label} is a link to nothing: remove it, or make it point at a file.`)
            }
            if (!inside(real, appRoot)) {
                throw new AssetLinkError(
                    `${label} links to ${real}, outside the app (${appRoot}): it would be published to the assets ` +
                        'bucket and bundled in the server. Copy the file into the app, or remove the link.',
                )
            }
        }
        const stat = statSync(real)
        if (stat.isDirectory()) {
            const canonical = isLink ? real : realpathSync.native(at)
            if (above.includes(canonical)) {
                throw new AssetLinkError(`${label} links back to a directory that holds it (${canonical}): remove it.`)
            }
            found.push({ rel, real, directory: true })
            for (const entry of readdirSync(real).sort()) {
                visit(path.join(real, entry), path.join(rel, entry), `${label}/${entry}`, [...above, canonical])
            }
        } else if (stat.isFile()) {
            found.push({ rel, real, directory: false })
        } else {
            throw new AssetLinkError(`${label} is neither a file nor a directory: remove it.`)
        }
    }
    visit(dir, '', name, [])
    return found
}

/**
 * Writes `assets` under `dest`, which is made (and any of its parents) when it does not exist.
 * @param {Asset[]} assets
 * @param {string} dest
 */
export function copyAssets(assets, dest) {
    mkdirSync(dest, { recursive: true })
    for (const asset of assets) {
        const to = path.join(dest, asset.rel)
        if (asset.directory) mkdirSync(to, { recursive: true })
        else copyFileSync(asset.real, to)
    }
}
