// @ts-check
// The static files `sssb package-server` publishes (`public/` and `.next/static`), read through their links with a
// check on each: a link is followed only when what it stands for is inside the app's directory, and is then copied
// as the file or directory it stands for, never as a link (the bundle holds no links, and S3 has none to hold:
// ../commands/package-server.js, safeinsights/sssb#1017). A dotenv file (`.env`, `.env.*`, the rule of
// ./materialize.js), or a link to one, is refused too (safeinsights/sssb#1024), and so is a link to the repository, the
// build output or a file named like a credential (safeinsights/sssb#1031). A link that stands for something outside
// the app, or for nothing, or that loops back into a directory being read, is refused whole: skipping it would ship an
// artifact that differs from the tree the adopter saw, and the file it names would be the one that mattered.
import { copyFileSync, lstatSync, mkdirSync, readdirSync, realpathSync, statSync } from 'node:fs'
import path from 'node:path'
import { DOTENV } from './materialize.js'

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
 * Directories whose name (in any letter case), anywhere in the app, marks what is inside as credentials, history, a
 * deploy's staged build or the app's local data.
 */
const SECRET_DIRECTORIES = new Set([
    '.git',
    '.ssh',
    '.aws',
    '.azure',
    '.gnupg',
    '.kube',
    '.docker',
    '.terraform',
    '.secrets',
    'secrets',
    'cdk.out',
    '.data',
])

/**
 * Names of the files that hold a credential, matched in any letter case against the name of what a link finally stands
 * for: package-manager and network credentials, private keys and key stores, cloud credentials, and Terraform state.
 */
const SECRET_FILES = [
    /^\.(?:npmrc|yarnrc|yarnrc\.yml|netrc|pypirc|git-credentials|pgpass|htpasswd|dockercfg)$/i,
    /^\.(?:envrc|sentryclirc|terraformrc|dev\.vars)$/i,
    /^(?!.*\.pub$)id_(?:rsa|dsa|ecdsa|ed25519)(?:_sk)?(?:[._-].*)?$/i,
    /\.(?:pem|key|p8|p12|pfx|jks|keystore|ppk|kdbx)$/i,
    /^credentials(?:\.json)?$/i,
    /^(?:service[-_]account[^/]*|application_default_credentials)\.json$/i,
    /^secrets?\.(?:json|ya?ml|toml|txt)$/i,
    /\.(?:tfstate|tfvars)(?:\.backup)?$/i,
]

/**
 * A native real path, or `fallback` where there is nothing at `at`.
 * @param {string} at
 * @param {string} fallback
 */
function realOr(at, fallback) {
    try {
        return realpathSync.native(at)
    } catch {
        return fallback
    }
}

/**
 * Why `real` (a native real path inside `appRoot`, reached through a link) must not be published, or null. The build
 * output is judged where `.next` really is, so a `.next` that is itself a link into the app is no way around it.
 * @param {string} real
 * @param {string} appRoot
 * @returns {string | null}
 */
function secretPart(real, appRoot) {
    const build = realOr(path.join(appRoot, '.next'), path.join(appRoot, '.next'))
    const served = realOr(path.join(appRoot, '.next', 'static'), path.join(build, 'static'))
    if (inside(real, build) && !inside(real, served)) return 'the build output outside `.next/static`'
    const directory = path
        .relative(appRoot, real)
        .split(path.sep)
        .find((segment) => SECRET_DIRECTORIES.has(segment.toLowerCase()))
    if (directory !== undefined) return `a \`${directory}\` directory`
    return null
}

/**
 * Every file and directory under `dir`, in a stable order (a directory before what it holds), with each link replaced
 * by what it stands for. Throws an `AssetLinkError` for a link that stands for anything outside `appRoot`.
 * @param {string} dir the directory to read (it may itself be a link)
 * @param {string} name what to call it in a message, relative to the app: `public`
 * @param {string} appRoot the app's directory, as a native real path
 * @param {string} [forbidden] a directory (a native real path, or where one would be) nothing may stand for: the
 * output, which the command empties before it copies
 * @returns {Asset[]}
 */
export function resolveAssets(dir, name, appRoot, forbidden) {
    /** @type {Asset[]} */
    const found = []
    /**
     * @param {string} at
     * @param {string} rel
     * @param {string} label
     * @param {string[]} above real paths of the directories being read
     * @param {boolean} linked a link, this entry's or one of its directories', led here
     */
    const visit = (at, rel, label, above, linked) => {
        const isLink = lstatSync(at).isSymbolicLink()
        let real = at
        if (isLink || above.length === 0) {
            // The root too, linked or not: a `.next` that is a link out of the app holds files that are not the app's.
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
        if (forbidden !== undefined && inside(real, forbidden)) {
            throw new AssetLinkError(
                `${label} stands for ${real}, inside the output directory, which is emptied before anything is copied: ` +
                    'remove it.',
            )
        }
        // Where a link leads is where its reader cannot see, so what it reaches is held to a list of what must not be
        // published. A file or directory placed in the tree itself is the adopter's own act, and is not.
        const reason = isLink || linked ? secretPart(real, appRoot) : null
        if (reason !== null) {
            throw new AssetLinkError(
                `${label} stands for ${real}, ${reason}: it would be published to the assets bucket and bundled in ` +
                    'the server, where anyone can read it. Remove the link.',
            )
        }
        const stat = statSync(real)
        // The root is copied as a directory's contents: a file there (or a link to one) would be copied onto the
        // directory it is to fill, after the output had been emptied.
        if (above.length === 0 && !stat.isDirectory()) {
            throw new AssetLinkError(
                `${label} is not a directory${isLink ? ` (it links to ${real})` : ''}: make it a directory ` +
                    'of the files to publish, or remove it.',
            )
        }
        if (stat.isDirectory()) {
            const canonical = real
            if (above.includes(canonical)) {
                throw new AssetLinkError(`${label} links back to a directory that holds it (${canonical}): remove it.`)
            }
            found.push({ rel, real, directory: true })
            for (const entry of readdirSync(real).sort()) {
                visit(
                    path.join(real, entry),
                    path.join(rel, entry),
                    `${label}/${entry}`,
                    [...above, canonical],
                    // A linked root is the adopter's own directory under another path: what it holds is placed, not led to.
                    (isLink && above.length > 0) || linked,
                )
            }
        } else if (stat.isFile()) {
            // The server tree's name rule (./materialize.js, which leaves such a file out), applied to the entry's own
            // name and, for a link, to the name of the file it finally stands for (the server tree tests the entry's
            // name alone). Here it is refused, not left out: these files are published to anyone, and a file of
            // secrets in them is a mistake the adopter should be told of. What it does not see: a hop of a link chain
            // named like one, a hard link, a directory so named, and a secret under another name.
            const named = DOTENV.test(path.basename(rel))
            if (named || DOTENV.test(path.basename(real))) {
                throw new AssetLinkError(
                    `${label}${named ? ' is named as a dotenv file (`.env`, `.env.*`)' : ` links to ${real}, a dotenv file`}: ` +
                        'it would be published to the assets bucket and bundled in the server, where anyone can ' +
                        'read it. Remove it, or rename the file if it holds no environment.',
                )
            }
            if ((isLink || linked) && SECRET_FILES.some((pattern) => pattern.test(path.basename(real)))) {
                throw new AssetLinkError(
                    `${label} stands for ${real}, a file named like a credential: it would be published to the assets ` +
                        'bucket and bundled in the server, where anyone can read it. Remove the link, or copy the ' +
                        'file into `public/` under its own name if it is meant to be public.',
                )
            }
            found.push({ rel, real, directory: false })
        } else {
            throw new AssetLinkError(`${label} is neither a file nor a directory: remove it.`)
        }
    }
    visit(dir, '', name, [], false)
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
