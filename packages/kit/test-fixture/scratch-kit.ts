import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'

/**
 * Installs a stand-in `@sssb/kit` at `<dir>/node_modules/@sssb/kit`, holding only the modules the scan identifies by
 * the file they resolve to (safeinsights/sssb#478): a case's spelled `@sssb/kit/authz/authorize` counts only where it
 * resolves, from the app's directory, to the file the kit's `exports` names. A case below `dir` finds it as an
 * installed package; a case that links its own `node_modules/@sssb/kit` gets that one instead. The authorization scan's
 * own tests use it (`packages/kit/src/authz`); nothing of the fixture's app seam does.
 */
export function installScratchKit(dir: string): void {
    const kit = path.join(dir, 'node_modules/@sssb/kit')
    const modules: Record<string, string> = {
        './authz/authorize': 'export function authorize(..._args: unknown[]): void {}\n',
        './adapters/index': 'export const auth = {}\nexport const isSimulated = true\n',
        './server-lib/person-caller': 'export async function requirePersonCaller(..._args: unknown[]) { return {} }\n',
        './server-lib/service-caller':
            'export function withServiceCaller(handler: unknown, _options?: unknown) { return handler }\n',
    }
    const exports: Record<string, string> = { './package.json': './package.json' }
    for (const [subpath, source] of Object.entries(modules)) {
        exports[subpath] = `./src/${subpath.slice(2)}.ts`
        mkdirSync(path.dirname(path.join(kit, exports[subpath])), { recursive: true })
        writeFileSync(path.join(kit, exports[subpath]), source)
    }
    writeFileSync(path.join(kit, 'package.json'), JSON.stringify({ name: '@sssb/kit', exports }))
}
