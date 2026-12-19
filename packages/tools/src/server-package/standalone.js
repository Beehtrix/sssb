// @ts-check
// Where Next put an app's standalone server. In a monorepo Next nests the standalone output under the app's path
// relative to the inferred workspace root, so the server is at `.next/standalone/<…>/apps/<app>/server.js`, not at the
// top, and static assets must sit beside THAT file. The exact prefix depends on where Next infers the root, so it is
// discovered rather than assumed.
import { existsSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { workspaceRootOf } from '../app.js'

/**
 * The app's path from its workspace's root, or undefined for an app in no pnpm workspace (a repository that is one
 * package), whose server.js is found by looking.
 * @param {string} appDir
 * @returns {string | undefined}
 */
export function appPathInWorkspace(appDir) {
    try {
        return path.relative(workspaceRootOf(appDir), appDir)
    } catch {
        return undefined
    }
}

/**
 * The server.js Next emitted, wherever it nested it, or null: at `appPath` under `dir` when it is there (the app's
 * path from the workspace's root, where Next puts it when it infers that root), else the first one found.
 * @param {string} dir the app's `.next/standalone`
 * @param {string} [appPath]
 * @returns {string | null}
 */
export function findServer(dir, appPath) {
    if (appPath !== undefined) {
        const expected = path.join(dir, appPath, 'server.js')
        if (existsSync(expected)) return expected
    }
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))
    for (const entry of entries) {
        if (entry.isFile() && entry.name === 'server.js') return path.join(dir, entry.name)
    }
    for (const entry of entries) {
        if (entry.isDirectory() && entry.name !== 'node_modules' && entry.name !== '.next') {
            const found = findServer(path.join(dir, entry.name))
            if (found) return found
        }
    }
    return null
}
