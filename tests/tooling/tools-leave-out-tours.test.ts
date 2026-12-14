import {
    existsSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    realpathSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from 'node:fs'
import path from 'node:path'
import type { Plugin, PluginOption } from 'vite'
import { describe, expect, it } from 'vitest'
import { leaveOutTours } from '../../packages/tools/src/leave-out-tours.js'
import { staticDemoConfig } from '../../packages/tools/src/vite.js'
import { makeTestTmpDir } from '../support/tmp-dir'

/**
 * `staticDemoConfig({ tours: false })` (safeinsights/sssb#656): the preset swaps the kit's tour engine for the kit's
 * stand-in, matched by the file the import resolves to inside the app's own `@sssb/kit`, never by a specifier's text.
 * The plugin's hooks are called directly, with a context that resolves the way Vite would.
 */
const WS = realpathSync(makeTestTmpDir('sssb-tools-tours-'))

function write(file: string, text: string) {
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, text)
}

/** An app with a fake `@sssb/kit` that publishes the engine and ships the stand-in beside it. */
function makeApp(name: string, { standIn = true } = {}) {
    const app = path.join(WS, name)
    write(path.join(app, 'package.json'), JSON.stringify({ name }))
    const kit = path.join(app, 'node_modules', '@sssb', 'kit')
    write(
        path.join(kit, 'package.json'),
        JSON.stringify({
            name: '@sssb/kit',
            version: '0.0.0',
            exports: {
                './package.json': './package.json',
                './demo-static/tour/use-tours': './src/demo-static/tour/use-tours.tsx',
            },
        }),
    )
    const tour = path.join(kit, 'src', 'demo-static', 'tour')
    write(path.join(tour, 'use-tours.tsx'), 'export function useTours() {}\n')
    if (standIn) write(path.join(tour, 'no-tours.ts'), 'export function useTours() {}\n')
    write(path.join(tour, 'pace.ts'), 'export {}\n')
    write(path.join(kit, 'src', 'demo-static', 'shell.tsx'), "import { useTours } from './tour/use-tours'\n")
    return {
        app,
        engine: path.join(tour, 'use-tours.tsx'),
        standIn: path.join(tour, 'no-tours.ts'),
        pace: path.join(tour, 'pace.ts'),
        shell: path.join(kit, 'src', 'demo-static', 'shell.tsx'),
    }
}

type ResolveId = (this: unknown, source: string, importer: string | undefined, options: object) => unknown
type Hook = (this: unknown, ...args: unknown[]) => unknown

/** A plugin context whose `resolve` answers `target` (Vite's own resolution, stood in for), and whose `error` throws. */
function context(target: string | null) {
    return {
        resolve: async () => (target === null ? null : { id: target }),
        error: (message: string) => {
            throw new Error(message)
        },
    }
}

/** A fresh plugin for `app`, told it runs in `command`. */
function plugin(app: string, command: 'build' | 'serve' = 'build') {
    const p = leaveOutTours(app)
    ;(p.configResolved as unknown as Hook).call({}, { command })
    return p
}

const resolveId = (p: Plugin, target: string | null, source: string, importer?: string) =>
    (p.resolveId as unknown as ResolveId).call(context(target), source, importer, {})

describe('leaveOutTours', () => {
    const one = makeApp('one')

    it('resolves the engine the shell imports to the stand-in beside it', async () => {
        const p = plugin(one.app)
        expect(await resolveId(p, one.engine, './tour/use-tours', one.shell)).toBe(realpathSync(one.standIn))
    })

    it('matches the engine by the file it resolves to, whatever the specifier says', async () => {
        const p = plugin(one.app)
        expect(await resolveId(p, one.engine, '@sssb/kit/demo-static/tour/use-tours', one.shell)).toBe(
            realpathSync(one.standIn),
        )
        // A query is kept: what it asks of the module is asked of the stand-in.
        expect(await resolveId(p, `${one.engine}?v=1`, './tour/use-tours.tsx', one.shell)).toBe(
            `${realpathSync(one.standIn)}?v=1`,
        )
    })

    it('matches the engine reached through a symlink, as a workspace link or preserveSymlinks gives it', async () => {
        const linked = path.join(WS, 'linked-tour')
        symlinkSync(path.dirname(one.engine), linked)
        const p = plugin(one.app)
        expect(await resolveId(p, path.join(linked, 'use-tours.tsx'), './tour/use-tours', one.shell)).toBe(
            realpathSync(one.standIn),
        )
        expect(() => (p.load as unknown as Hook).call(context(null), path.join(linked, 'use-tours.tsx'))).toThrow(
            'tours: false',
        )
    })

    it('leaves every other module alone, a tour module and a look-alike name included', async () => {
        const p = plugin(one.app)
        expect(await resolveId(p, one.pace, './tour/pace', one.shell)).toBeNull()
        // An app's own module named like the engine is not the engine.
        const own = path.join(one.app, 'src', 'use-tours.tsx')
        write(own, 'export {}\n')
        expect(await resolveId(p, own, './use-tours', path.join(one.app, 'src', 'x.ts'))).toEqual({ id: own })
        expect(await resolveId(p, null, './use-tours', path.join(one.app, 'src', 'x.ts'))).toBeNull()
    })

    it("never swaps another instance's engine for the app's stand-in", async () => {
        const other = makeApp('other')
        const p = plugin(one.app)
        expect(await resolveId(p, other.engine, './tour/use-tours', other.shell)).toEqual({ id: other.engine })
    })

    it('fails a build that loads the engine all the same', () => {
        const p = plugin(one.app)
        expect(() => (p.load as unknown as Hook).call(context(null), one.engine)).toThrow('tours: false')
        expect((p.load as unknown as Hook).call(context(null), one.pace)).toBeNull()
    })

    it('fails a build in which the engine was never imported, since the option then leaves nothing out', async () => {
        const p = plugin(one.app)
        const buildEnd = p.buildEnd as unknown as Hook
        expect(() => buildEnd.call(context(null))).toThrow('never imported')
        // A build that failed already says why; this check does not pile on.
        expect(buildEnd.call(context(null), new Error('earlier'))).toBeUndefined()
        // The dev server loads modules as they are asked for, so only a build is held to it.
        const served = plugin(one.app, 'serve')
        expect((served.buildEnd as unknown as Hook).call(context(null))).toBeUndefined()
        // Once swapped, the build passes.
        await resolveId(p, one.engine, './tour/use-tours', one.shell)
        expect(buildEnd.call(context(null))).toBeUndefined()
    })

    it('refuses, when the config loads, a kit that ships no stand-in', () => {
        const bare = makeApp('bare', { standIn: false })
        expect(() => leaveOutTours(bare.app)).toThrow('no-tours.ts')
    })

    it('refuses, when the config loads, a kit that does not publish the engine', () => {
        const gone = makeApp('gone')
        rmSync(path.join(gone.app, 'node_modules', '@sssb', 'kit', 'package.json'))
        write(
            path.join(gone.app, 'node_modules', '@sssb', 'kit', 'package.json'),
            JSON.stringify({ name: '@sssb/kit', version: '0.0.0', exports: { './package.json': './package.json' } }),
        )
        expect(() => leaveOutTours(gone.app)).toThrow('demo-static/tour/use-tours')
    })
})

describe('staticDemoConfig({ tours })', () => {
    const flatten = (plugins: PluginOption[] | undefined): Plugin[] => (plugins ?? []).flat(Infinity as 1) as Plugin[]
    // Whichever app of this tree builds a static demo: no name is assumed.
    const appsDir = path.resolve(__dirname, '../../apps')
    const appDir = readdirSync(appsDir)
        .map((name) => path.join(appsDir, name))
        .find((dir) => {
            const manifest = path.join(dir, 'package.json')
            if (!existsSync(manifest)) return false
            const devDependencies = JSON.parse(readFileSync(manifest, 'utf8')).devDependencies ?? {}
            return '@vitejs/plugin-react' in devDependencies && 'vite-plugin-singlefile' in devDependencies
        })
    if (appDir === undefined) throw new Error('no app in this tree builds a static demo')
    const names = async (tours?: boolean) =>
        flatten((await staticDemoConfig(tours === undefined ? { appDir } : { appDir, tours })).plugins).map(
            (p) => p.name,
        )

    it('keeps the engine by default and with `tours: true`', async () => {
        expect(await names()).not.toContain('sssb:leave-out-tours')
        expect(await names(true)).not.toContain('sssb:leave-out-tours')
    })

    it('swaps it with `tours: false`, right after the framework guard', async () => {
        const plugins = await names(false)
        expect(plugins.slice(0, 2)).toEqual(['sssb:framework-guard', 'sssb:leave-out-tours'])
    })
})
