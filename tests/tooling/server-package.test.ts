import { spawn, spawnSync } from 'node:child_process'
import {
    chmodSync,
    existsSync,
    lstatSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    realpathSync,
    renameSync,
    rmSync,
    statSync,
    symlinkSync,
    writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { standIns } from '../../packages/tools/src/commands/check-server.js'
import { runScript } from '../../packages/tools/src/commands/package-server.js'
import { materialize, MaterializeError } from '../../packages/tools/src/server-package/materialize.js'
import { findServer } from '../../packages/tools/src/server-package/standalone.js'
import { readZip, writeZip } from '../../packages/tools/src/server-package/zip.js'
import { makeTestTmpDir } from '../support/tmp-dir'

/**
 * `sssb package-server` and `sssb check-server` (ADR-0001, addendum 2026-12-18). The packaged server must resolve every
 * package as the standalone build did, with no link in it: a plain copy of pnpm's links (`cp -RL`, CDK's zip of a
 * directory) leaves each package away from its dependencies, and the server dies on its first `require`. The fixture
 * is a small pnpm-shaped tree whose modules report who they resolved, so the copy is judged by running it.
 */
const ROOT = path.resolve(__dirname, '../..')
const SSSB = path.join(ROOT, 'packages/tools/bin/sssb.js')

function write(file: string, text: string, mode?: number) {
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, text)
    if (mode !== undefined) chmodSync(file, mode)
}

function link(at: string, target: string) {
    mkdirSync(path.dirname(at), { recursive: true })
    symlinkSync(path.relative(path.dirname(at), target), at)
}

/** A package in pnpm's virtual store: `.pnpm/<name>@<version>/node_modules/<name>`, its dependencies linked beside it. */
function storePackage(root: string, name: string, version: string, body: string, deps: Record<string, string> = {}) {
    const store = path.join(root, 'node_modules', '.pnpm', `${name.replace('/', '+')}@${version}`, 'node_modules')
    const dir = path.join(store, name)
    write(path.join(dir, 'package.json'), JSON.stringify({ name, version, main: 'index.js' }))
    write(path.join(dir, 'index.js'), body)
    for (const [dep, depVersion] of Object.entries(deps)) {
        link(
            path.join(store, dep),
            path.join(root, 'node_modules', '.pnpm', `${dep.replace('/', '+')}@${depVersion}`, 'node_modules', dep),
        )
    }
    return dir
}

/**
 * A standalone tree shaped as Next writes one under pnpm: `a` and `d` both use `c` (one instance), `a` uses `b@1` and
 * `d` uses `b@2` (two), the app reaches `d` and a scoped `@s/e` through its own links and a hashed alias in `.next`,
 * and pnpm's hoisting directory serves `c` to `e`, which does not declare it.
 */
function standaloneTree(root: string) {
    storePackage(root, 'c', '1.0.0', "module.exports = { id: 'c1' }\n")
    storePackage(root, 'b', '1.0.0', "module.exports = { id: 'b1', c: require('c') }\n", { c: '1.0.0' })
    storePackage(root, 'b', '2.0.0', "module.exports = { id: 'b2' }\n")
    // `h` is shared by `a` and `d` too, and pnpm did not hoist it.
    storePackage(root, 'h', '1.0.0', "module.exports = { id: 'h1' }\n")
    storePackage(
        root,
        'a',
        '1.0.0',
        "module.exports = { id: 'a1', b: require('b'), c: require('c'), h: require('h') }\n",
        {
            b: '1.0.0',
            c: '1.0.0',
            h: '1.0.0',
        },
    )
    storePackage(
        root,
        'd',
        '1.0.0',
        "module.exports = { id: 'd1', b: require('b'), c: require('c'), h: require('h') }\n",
        {
            b: '2.0.0',
            c: '1.0.0',
            h: '1.0.0',
        },
    )
    storePackage(root, 'f', '1.0.0', "module.exports = { id: 'f1' }\n")
    storePackage(root, '@s/e', '1.0.0', "module.exports = { id: 'e1', c: require('c'), f: require('f') }\n", {
        f: '1.0.0',
    })
    // `g` carries its own `x@2` in its node_modules, which wins over its pnpm sibling `x@1`.
    storePackage(root, 'x', '1.0.0', "module.exports = { id: 'x1' }\n")
    const g = storePackage(root, 'g', '1.0.0', "module.exports = { id: 'g1', x: require('x') }\n", { x: '1.0.0' })
    write(path.join(g, 'node_modules', 'x', 'package.json'), JSON.stringify({ name: 'x', version: '2.0.0' }))
    write(path.join(g, 'node_modules', 'x', 'index.js'), "module.exports = { id: 'x2' }\n")
    link(
        path.join(root, 'node_modules', '.pnpm', 'node_modules', 'c'),
        path.join(root, 'node_modules/.pnpm/c@1.0.0/node_modules/c'),
    )
    link(path.join(root, 'node_modules', 'a'), path.join(root, 'node_modules/.pnpm/a@1.0.0/node_modules/a'))
    const app = path.join(root, 'apps', 'web')
    link(path.join(app, 'node_modules', 'd'), path.join(root, 'node_modules/.pnpm/d@1.0.0/node_modules/d'))
    link(path.join(app, 'node_modules', '@s', 'e'), path.join(root, 'node_modules/.pnpm/@s+e@1.0.0/node_modules/@s/e'))
    link(path.join(app, 'node_modules', 'g'), path.join(root, 'node_modules/.pnpm/g@1.0.0/node_modules/g'))
    link(
        path.join(app, '.next', 'node_modules', 'a-0123abcd'),
        path.join(root, 'node_modules/.pnpm/a@1.0.0/node_modules/a'),
    )
    write(path.join(app, '.next', 'server', 'chunk.js'), "module.exports = require('a-0123abcd')\n")
    write(
        path.join(app, 'report.js'),
        [
            "const a = require('a'), d = require('d'), e = require('@s/e'), g = require('g')",
            "const aliased = require('./.next/server/chunk.js')",
            'let appSeesB = true',
            "try { require('b') } catch { appSeesB = false }",
            'console.log(JSON.stringify({',
            '  a: a.id, ab: a.b.id, ac: a.c.id, d: d.id, db: d.b.id, e: e.id, ec: e.c.id, ef: e.f.id, gx: g.x.id,',
            '  oneC: a.c === d.c && d.c === a.b.c && a.c === e.c, oneH: a.h === d.h, oneA: a === aliased, appSeesB,',
            '}))',
        ].join('\n'),
    )
    return app
}

function report(app: string) {
    const result = spawnSync(process.execPath, [path.join(app, 'report.js')], { cwd: app, encoding: 'utf8' })
    if (result.status !== 0) return { error: result.stderr }
    return JSON.parse(result.stdout) as Record<string, unknown>
}

function filesNamed(dir: string, name: string): string[] {
    const found: string[] = []
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const at = path.join(dir, entry.name)
        if (entry.isDirectory()) found.push(...filesNamed(at, name))
        else if (entry.name === name) found.push(at)
    }
    return found
}

function linksUnder(dir: string): string[] {
    const found: string[] = []
    for (const name of readdirSync(dir)) {
        const at = path.join(dir, name)
        const stat = lstatSync(at)
        if (stat.isSymbolicLink()) found.push(at)
        else if (stat.isDirectory()) found.push(...linksUnder(at))
    }
    return found
}

describe('materialize', () => {
    it('copies a pnpm tree with no links in it, every package resolving as in the original', () => {
        const scratch = realpathSync(makeTestTmpDir('sssb-server-package-'))
        const app = standaloneTree(path.join(scratch, 'standalone'))
        const before = report(app)
        expect(before).toEqual({
            a: 'a1',
            ab: 'b1',
            ac: 'c1',
            d: 'd1',
            db: 'b2',
            e: 'e1',
            ec: 'c1',
            ef: 'f1',
            gx: 'x2',
            oneC: true,
            oneH: true,
            oneA: true,
            appSeesB: false,
        })
        const out = path.join(scratch, 'out')
        materialize(path.join(scratch, 'standalone'), out)
        expect(linksUnder(out)).toEqual([])
        // Every name resolves to the same package. A package reached under a second name (Next's hashed alias of a
        // server-external package) is a second copy, so a second instance, where the links made it one.
        // And a package placed at the top is found by code that never declared it, where pnpm's layout hid it
        // (`appSeesB`): a name that resolved to nothing may now resolve.
        expect(report(path.join(out, 'apps', 'web'))).toEqual({ ...before, oneA: false, appSeesB: true })
        // Each package once, at the top, hoisted by pnpm (`c`) or not (`h`); the second `b` under the package that
        // uses it.
        expect(readFileSync(path.join(out, 'node_modules/b/index.js'), 'utf8')).toContain('b1')
        expect(readFileSync(path.join(out, 'node_modules/d/node_modules/b/index.js'), 'utf8')).toContain('b2')
        // `a` is reached under a second name, Next's hashed alias, as well; `x1` is shadowed by `g`'s own `x2`.
        for (const [id, count] of Object.entries({ a1: 2, b1: 1, b2: 1, c1: 1, d1: 1, h1: 1, x1: 0, x2: 1 })) {
            const copies = filesNamed(out, 'index.js').filter((file) => readFileSync(file, 'utf8').includes(`'${id}'`))
            expect(copies, id).toHaveLength(count)
        }
        expect(existsSync(path.join(out, 'node_modules', '.pnpm'))).toBe(false)
    })

    it('fails the way a plain copy of the links does, which is what it exists to avoid', () => {
        const scratch = realpathSync(makeTestTmpDir('sssb-server-package-'))
        const app = standaloneTree(path.join(scratch, 'standalone'))
        const copy = path.join(scratch, 'followed')
        expect(spawnSync('cp', ['-RL', path.dirname(path.dirname(app)), copy]).status).toBe(0)
        expect(report(path.join(copy, 'apps', 'web'))).toEqual({
            error: expect.stringContaining("Cannot find module 'b'"),
        })
    })

    it("keeps a package found in another package's own node_modules where it resolves what lies above it", () => {
        const scratch = realpathSync(makeTestTmpDir('sssb-server-package-'))
        const root = path.join(scratch, 'standalone')
        // `p` depends on `s@2` (its pnpm sibling) and bundles `q`, which uses `s` too; the top holds `s@1`.
        storePackage(root, 's', '1.0.0', "module.exports = { id: 's1' }\n")
        storePackage(root, 's', '2.0.0', "module.exports = { id: 's2' }\n")
        const p = storePackage(root, 'p', '1.0.0', "module.exports = { id: 'p1', q: require('q') }\n", { s: '2.0.0' })
        write(path.join(p, 'node_modules/q/package.json'), JSON.stringify({ name: 'q', main: 'index.js' }))
        write(path.join(p, 'node_modules/q/index.js'), "module.exports = { id: 'q1', s: require('s') }\n")
        link(path.join(root, 'node_modules/s'), path.join(root, 'node_modules/.pnpm/s@1.0.0/node_modules/s'))
        const app = path.join(root, 'apps/web')
        link(path.join(app, 'node_modules/p'), p)
        // An app's own real (npm-style) entry `foo`, holding `bar`, which uses the app's `z@2`; the top holds `z@1`.
        storePackage(root, 'z', '1.0.0', "module.exports = { id: 'z1' }\n")
        storePackage(root, 'z', '2.0.0', "module.exports = { id: 'z2' }\n")
        link(path.join(root, 'node_modules/z'), path.join(root, 'node_modules/.pnpm/z@1.0.0/node_modules/z'))
        link(path.join(app, 'node_modules/z'), path.join(root, 'node_modules/.pnpm/z@2.0.0/node_modules/z'))
        write(path.join(app, 'node_modules/foo/package.json'), JSON.stringify({ name: 'foo', main: 'index.js' }))
        write(path.join(app, 'node_modules/foo/index.js'), "module.exports = require('bar')\n")
        write(path.join(app, 'node_modules/foo/node_modules/bar/package.json'), '{"name":"bar","main":"index.js"}')
        write(path.join(app, 'node_modules/foo/node_modules/bar/index.js'), "module.exports = { z: require('z').id }\n")
        write(
            path.join(app, 'report.js'),
            "console.log(JSON.stringify({ qs: require('p').q.s.id, barZ: require('foo').z }))\n",
        )
        const before = report(app)
        expect(before).toEqual({ qs: 's2', barZ: 'z2' })
        materialize(root, path.join(scratch, 'out'))
        expect(report(path.join(scratch, 'out/apps/web'))).toEqual(before)
    })

    it('keeps an app entry, a workspace package and a link into a package from changing what others resolve', () => {
        const scratch = realpathSync(makeTestTmpDir('sssb-server-package-'))
        const root = path.join(scratch, 'standalone')
        const app = path.join(root, 'apps/web')
        // The app has a real `s` of its own, and `m@2`, nested under it since the top holds `m@1`, declares `s@2`.
        write(path.join(app, 'node_modules/s/package.json'), '{"name":"s","main":"index.js"}')
        write(path.join(app, 'node_modules/s/index.js'), "module.exports = { id: 's-app' }\n")
        storePackage(root, 's', '2.0.0', "module.exports = { id: 's2' }\n")
        storePackage(root, 'm', '1.0.0', "module.exports = { id: 'm1' }\n")
        storePackage(root, 'm', '2.0.0', "module.exports = { id: 'm2', s: require('s').id }\n", { s: '2.0.0' })
        link(path.join(root, 'node_modules/m'), path.join(root, 'node_modules/.pnpm/m@1.0.0/node_modules/m'))
        link(path.join(app, 'node_modules/m'), path.join(root, 'node_modules/.pnpm/m@2.0.0/node_modules/m'))
        // A workspace package uses `y`, which only the top holds for it, while the app has `y@2`.
        storePackage(root, 'y', '1.0.0', "module.exports = { id: 'y1' }\n")
        storePackage(root, 'y', '2.0.0', "module.exports = { id: 'y2' }\n")
        link(path.join(root, 'node_modules/y'), path.join(root, 'node_modules/.pnpm/y@1.0.0/node_modules/y'))
        link(path.join(app, 'node_modules/y'), path.join(root, 'node_modules/.pnpm/y@2.0.0/node_modules/y'))
        write(path.join(root, 'packages/foo/package.json'), '{"name":"@acme/foo","main":"index.js"}')
        write(path.join(root, 'packages/foo/index.js'), "module.exports = { y: require('y').id }\n")
        link(path.join(app, 'node_modules/@acme/foo'), path.join(root, 'packages/foo'))
        // A link into a package's subdirectory, which resolves that package's own node_modules.
        write(path.join(root, 'node_modules/w/package.json'), '{"name":"w"}')
        write(path.join(root, 'node_modules/w/sub/index.js'), "module.exports = { k: require('k').id }\n")
        write(path.join(root, 'node_modules/w/node_modules/k/package.json'), '{"name":"k","main":"index.js"}')
        write(path.join(root, 'node_modules/w/node_modules/k/index.js'), "module.exports = { id: 'k-inner' }\n")
        link(path.join(app, 'node_modules/sub'), path.join(root, 'node_modules/w/sub'))
        write(
            path.join(app, 'report.js'),
            "console.log(JSON.stringify({ ms: require('m').s, fooY: require('@acme/foo').y, subK: require('sub').k, s: require('s').id }))\n",
        )
        const before = report(app)
        expect(before).toEqual({ ms: 's2', fooY: 'y1', subK: 'k-inner', s: 's-app' })
        materialize(root, path.join(scratch, 'out'))
        expect(report(path.join(scratch, 'out/apps/web'))).toEqual(before)
    })

    it("finds the app's own server.js before any other the build holds", () => {
        const scratch = realpathSync(makeTestTmpDir('sssb-server-package-'))
        write(path.join(scratch, 'aaa/server.js'), '')
        write(path.join(scratch, 'apps/web/server.js'), '')
        expect(findServer(scratch, 'apps/web')).toBe(path.join(scratch, 'apps/web/server.js'))
        expect(findServer(scratch)).toBe(path.join(scratch, 'aaa/server.js'))
    })

    it('leaves out every .env and .env.* file, linked or not, and nothing else named like one', () => {
        const scratch = realpathSync(makeTestTmpDir('sssb-server-package-'))
        const app = standaloneTree(path.join(scratch, 'standalone'))
        for (const name of ['.env', '.env.local', '.env.production']) write(path.join(app, name), 'SECRET=1\n')
        write(path.join(app, 'config', '.env'), 'SECRET=1\n')
        link(path.join(app, '.env.linked'), path.join(app, '.env'))
        for (const name of ['.envrc', 'x.env', '.environment', 'env']) write(path.join(app, name), 'kept\n')
        const out = path.join(scratch, 'out')
        materialize(path.join(scratch, 'standalone'), out)
        const copied = path.join(out, 'apps', 'web')
        for (const name of ['.env', '.env.local', '.env.production', '.env.linked', 'config/.env'])
            expect(existsSync(path.join(copied, name)), name).toBe(false)
        for (const name of ['.envrc', 'x.env', '.environment', 'env'])
            expect(existsSync(path.join(copied, name)), name).toBe(true)
        expect(report(copied)).toMatchObject({ a: 'a1', d: 'd1' })
    })

    it('refuses a link out of the tree, and drops a link to nothing', () => {
        const scratch = realpathSync(makeTestTmpDir('sssb-server-package-'))
        const root = path.join(scratch, 'standalone')
        write(path.join(root, 'apps/web/server.js'), '')
        link(path.join(root, 'apps/web/node_modules/gone'), path.join(root, 'nowhere'))
        materialize(root, path.join(scratch, 'out'))
        expect(existsSync(path.join(scratch, 'out/apps/web/node_modules/gone'))).toBe(false)

        write(path.join(scratch, 'outside/package.json'), '{}')
        link(path.join(root, 'apps/web/node_modules/outside'), path.join(scratch, 'outside'))
        expect(() => materialize(root, path.join(scratch, 'out2'))).toThrow(MaterializeError)
        expect(() => materialize(root, path.join(scratch, 'out3'))).toThrow(/outside the standalone build/)
    })
})

describe('the zip', () => {
    it('is the same bytes each time, keeps the execute bit, and unpacks to the same files', () => {
        const scratch = realpathSync(makeTestTmpDir('sssb-server-zip-'))
        const dir = path.join(scratch, 'tree')
        write(path.join(dir, 'run.sh'), '#!/bin/bash\necho hi\n', 0o755)
        write(path.join(dir, 'b/ä.txt'), 'x'.repeat(5000))
        write(path.join(dir, 'a.json'), '{}')
        writeZip(dir, path.join(scratch, 'one.zip'))
        writeZip(dir, path.join(scratch, 'two.zip'))
        expect(readFileSync(path.join(scratch, 'one.zip')).equals(readFileSync(path.join(scratch, 'two.zip')))).toBe(
            true,
        )
        expect(readZip(path.join(scratch, 'one.zip'), path.join(scratch, 'back'))).toBe(3)
        expect(statSync(path.join(scratch, 'back/run.sh')).mode & 0o777).toBe(0o755)
        expect(statSync(path.join(scratch, 'back/a.json')).mode & 0o777).toBe(0o644)
        expect(readFileSync(path.join(scratch, 'back/b/ä.txt'), 'utf8')).toBe('x'.repeat(5000))
        // Info-ZIP reads it too.
        expect(spawnSync('unzip', ['-tq', path.join(scratch, 'one.zip')]).status).toBe(0)
    })

    it('refuses an entry that would land outside the directory, and a damaged one', () => {
        const scratch = realpathSync(makeTestTmpDir('sssb-server-zip-'))
        write(path.join(scratch, 'tree/zz.js'), 'hello')
        writeZip(path.join(scratch, 'tree'), path.join(scratch, 'ok.zip'))
        const zip = readFileSync(path.join(scratch, 'ok.zip'))
        const climbing = Buffer.from(zip.toString('latin1').replaceAll('zz.js', '../zz'), 'latin1')
        writeFileSync(path.join(scratch, 'climb.zip'), climbing)
        expect(() => readZip(path.join(scratch, 'climb.zip'), path.join(scratch, 'out'))).toThrow(/outside/)
        const damaged = Buffer.from(zip)
        damaged[30 + 'zz.js'.length] ^= 0xff
        writeFileSync(path.join(scratch, 'damaged.zip'), damaged)
        expect(() => readZip(path.join(scratch, 'damaged.zip'), path.join(scratch, 'out2'))).toThrow()
        const linked = Buffer.from(zip)
        const central = linked.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]))
        linked.writeUInt32LE((0o120777 << 16) >>> 0, central + 38)
        writeFileSync(path.join(scratch, 'linked.zip'), linked)
        expect(() => readZip(path.join(scratch, 'linked.zip'), path.join(scratch, 'out3'))).toThrow(/is a link/)
    })
})

/**
 * A workspace with one app whose standalone build is the pnpm-shaped tree above, its server.js an HTTP server that
 * answers `/api/health` from what it requires and from its environment.
 */
function appWithBuild(serverBody: string) {
    const root = realpathSync(makeTestTmpDir('sssb-package-server-'))
    write(path.join(root, 'pnpm-workspace.yaml'), "packages:\n  - 'apps/*'\n")
    const app = path.join(root, 'apps', 'web')
    write(path.join(app, 'package.json'), JSON.stringify({ name: 'web' }))
    const standaloneApp = standaloneTree(path.join(app, '.next', 'standalone'))
    write(path.join(standaloneApp, 'server.js'), serverBody)
    write(path.join(app, '.next', 'static', 'chunks', 'main.js'), 'main')
    write(path.join(app, 'public', 'assets', 'logo.txt'), 'logo')
    write(path.join(app, 'public', 'robots.txt'), 'robots')
    return app
}

/** The server: answers 200 when its packages resolve and its environment is the stand-ins alone. */
const HEALTHY_SERVER = [
    "const a = require('a'), d = require('d')",
    "require('node:http').createServer((req, res) => {",
    "  const ok = req.url === '/api/health' && a.c === d.c && d.b.id === 'b2' &&",
    "    process.env.APP_MODE === 'real' && process.env.HOSTNAME === 'localhost' && !process.env.SSSB_TEST_LEAK &&",
    "    require('node:fs').existsSync(require('node:path').join(__dirname, '.next/static/chunks/main.js'))",
    '  res.statusCode = ok ? 200 : 500',
    '  res.end(JSON.stringify({ ok }))',
    '}).listen(Number(process.env.PORT), process.env.HOSTNAME)',
].join('\n')

/**
 * A server that answers 200 only when it listens on loopback alone: its own address is `127.0.0.1` or `::1`, and a
 * connection to the machine's first non-loopback IPv4 address, if it has one, is refused or goes unanswered.
 */
const LOOPBACK_SERVER = [
    "const os = require('node:os'), net = require('node:net'), http = require('node:http')",
    'const server = http.createServer((req, res) => {',
    '  const answer = (ok) => { res.statusCode = ok ? 200 : 500; res.end(JSON.stringify({ ok })) }',
    "  if (!['127.0.0.1', '::1'].includes(server.address().address)) return answer(false)",
    "  const external = Object.values(os.networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal)",
    '  if (!external) return answer(true)',
    '  const probe = net.connect({ host: external.address, port: Number(process.env.PORT) })',
    "  probe.on('connect', () => { probe.destroy(); answer(false) })",
    "  probe.on('error', () => answer(true))",
    '  probe.setTimeout(2000, () => { probe.destroy(); answer(true) })',
    '}).listen(Number(process.env.PORT), process.env.HOSTNAME)',
].join('\n')

function sssb(app: string, ...args: string[]) {
    const env: NodeJS.ProcessEnv = { ...process.env, SSSB_TEST_LEAK: '1' }
    for (const key of Object.keys(env)) if (key.startsWith('VITEST')) delete env[key]
    return spawnSync(process.execPath, [SSSB, ...args], { cwd: app, env, encoding: 'utf8', timeout: 60_000 })
}

describe('sssb package-server and sssb check-server', () => {
    it('package the build, the same bytes each time, and the packaged server answers its health request', () => {
        const app = appWithBuild(HEALTHY_SERVER)
        const packaged = sssb(app, 'package-server')
        expect(packaged.stderr).toBe('')
        expect(packaged.status).toBe(0)
        const out = path.join(app, '.next', 'sssb-server')
        const runSh = path.join(out, 'server', 'run.sh')
        expect(readFileSync(runSh, 'utf8')).toBe(runScript('apps/web/server.js'))
        expect(statSync(runSh).mode & 0o111).toBe(0o111)
        expect(readFileSync(path.join(out, 'server/apps/web/.next/static/chunks/main.js'), 'utf8')).toBe('main')
        expect(readFileSync(path.join(out, 'server/apps/web/public/robots.txt'), 'utf8')).toBe('robots')
        expect(readFileSync(path.join(out, 'static/_next/static/chunks/main.js'), 'utf8')).toBe('main')
        expect(readFileSync(path.join(out, 'static/assets/logo.txt'), 'utf8')).toBe('logo')
        expect(linksUnder(out)).toEqual([])
        const first = readFileSync(path.join(out, 'server.zip'))
        expect(sssb(app, 'package-server').status).toBe(0)
        expect(readFileSync(path.join(out, 'server.zip')).equals(first)).toBe(true)

        const checked = sssb(app, 'check-server')
        expect(checked.stderr).toBe('')
        expect(checked.stdout).toContain('GET /api/health answered 200')
        expect(checked.status).toBe(0)
    })

    it('fails a server that cannot load a module, one that answers an error, and a missing health route', () => {
        const app = appWithBuild("require('not-in-the-bundle')\n")
        expect(sssb(app, 'package-server').status).toBe(0)
        const missing = sssb(app, 'check-server', '--timeout', '20')
        expect(missing.status).toBe(1)
        expect(missing.stderr).toContain('the server exited before it answered')
        expect(missing.stderr).toContain("Cannot find module 'not-in-the-bundle'")

        const failing = appWithBuild(HEALTHY_SERVER.replace("process.env.APP_MODE === 'real'", 'false'))
        expect(sssb(failing, 'package-server').status).toBe(0)
        const answered = sssb(failing, 'check-server', '--timeout', '20')
        expect(answered.status).toBe(1)
        expect(answered.stderr).toContain('GET /api/health answered 500')

        const healthy = appWithBuild(HEALTHY_SERVER)
        expect(sssb(healthy, 'package-server').status).toBe(0)
        const elsewhere = sssb(healthy, 'check-server', '--path', '/api/elsewhere', '--timeout', '20')
        expect(elsewhere.status).toBe(1)
        expect(elsewhere.stderr).toContain('GET /api/elsewhere answered 500')
    })

    it('starts the stand-in server on loopback alone, and fails a bundle that listens on every address', () => {
        const app = appWithBuild(LOOPBACK_SERVER)
        expect(sssb(app, 'package-server').status).toBe(0)
        const checked = sssb(app, 'check-server', '--timeout', '20')
        expect(checked.stderr).toBe('')
        expect(checked.stdout).toContain('GET /api/health answered 200')
        expect(checked.status).toBe(0)

        // The fixture itself must see a wide bind: the same server, listening on 0.0.0.0 as the function's does.
        const wide = appWithBuild(LOOPBACK_SERVER.replace('process.env.HOSTNAME', "'0.0.0.0'"))
        expect(sssb(wide, 'package-server').status).toBe(0)
        const refused = sssb(wide, 'check-server', '--timeout', '5')
        expect(refused.status).toBe(1)
        // Asked where its port was proved free: on a machine whose `localhost` is `::1` first, an IPv4 wildcard is not
        // there, and nothing answers; on one whose `localhost` is `127.0.0.1`, the server answers its 500.
        expect(refused.stderr).toMatch(/GET \/api\/health answered 500|nothing answered GET \/api\/health/)
    })

    it('fails a bundle whose run.sh Lambda could not run, and passes --env to the server', () => {
        const app = appWithBuild(HEALTHY_SERVER)
        expect(sssb(app, 'package-server').status).toBe(0)
        const out = path.join(app, '.next', 'sssb-server')
        chmodSync(path.join(out, 'server', 'run.sh'), 0o644)
        writeZip(path.join(out, 'server'), path.join(out, 'server.zip'))
        const result = sssb(app, 'check-server')
        expect(result.status).toBe(1)
        expect(result.stderr).toContain('run.sh is not executable')

        expect(sssb(app, 'package-server').status).toBe(0)
        const overridden = sssb(app, 'check-server', '--env', 'APP_MODE=simulated', '--timeout', '20')
        expect(overridden.status).toBe(1)
        expect(overridden.stderr).toContain('answered 500')
    })

    it('packages an app in no pnpm workspace, its server.js at the top of the build', () => {
        const app = realpathSync(makeTestTmpDir('sssb-package-server-'))
        write(path.join(app, 'package.json'), JSON.stringify({ name: 'web' }))
        write(path.join(app, '.next/standalone/server.js'), '')
        write(path.join(app, '.next/static/chunks/main.js'), 'main')
        expect(sssb(app, 'package-server').stderr).toBe('')
        expect(readFileSync(path.join(app, '.next/sssb-server/server/run.sh'), 'utf8')).toBe(runScript('server.js'))
    })

    it('asks for a build first', () => {
        const root = realpathSync(makeTestTmpDir('sssb-package-server-'))
        write(path.join(root, 'pnpm-workspace.yaml'), "packages:\n  - 'apps/*'\n")
        write(path.join(root, 'apps/web/package.json'), '{"name":"web"}')
        const result = sssb(path.join(root, 'apps/web'), 'package-server')
        expect(result.status).toBe(1)
        expect(result.stderr).toContain('no standalone build')
        expect(sssb(path.join(root, 'apps/web'), 'check-server').stderr).toContain('Run `sssb package-server`')
    })
})

describe('sssb package-server and the links in public/ and .next/static', () => {
    /** The app of `appWithBuild` and a file outside it (`<root>/outside/secret.txt`), a sibling's name sharing its prefix too. */
    function appAndOutside() {
        const app = appWithBuild(HEALTHY_SERVER)
        const root = path.dirname(path.dirname(app))
        write(path.join(root, 'outside', 'secret.txt'), 'secret')
        write(path.join(root, 'outside', 'dir', 'inner.txt'), 'inner')
        write(path.join(path.dirname(app), 'web2', 'secret.txt'), 'sibling')
        return { app, root, outside: path.join(root, 'outside') }
    }
    const refusal = (app: string, label: string) => {
        const result = sssb(app, 'package-server')
        expect(result.status, label).toBe(1)
        expect(result.stderr, label).toContain('outside the app')
        expect(result.stderr, label).toContain(label)
        return result
    }

    it('copies a link that stays inside the app as the file or directory it stands for, never as a link', () => {
        const app = appWithBuild(HEALTHY_SERVER)
        link(path.join(app, 'public', 'logo-link.txt'), path.join(app, 'public', 'assets', 'logo.txt'))
        link(path.join(app, 'public', 'assets-link'), path.join(app, 'public', 'assets'))
        link(path.join(app, '.next', 'static', 'main-link.js'), path.join(app, '.next', 'static', 'chunks', 'main.js'))
        // Into the app but out of public/: still the app's own, so still the app's to publish.
        write(path.join(app, 'shared', 'brand.txt'), 'brand')
        link(path.join(app, 'public', 'brand.txt'), path.join(app, 'shared', 'brand.txt'))
        const packaged = sssb(app, 'package-server')
        expect(packaged.stderr).toBe('')
        expect(packaged.status).toBe(0)
        const out = path.join(app, '.next', 'sssb-server')
        expect(linksUnder(out)).toEqual([])
        for (const base of ['server/apps/web/public', 'static']) {
            expect(readFileSync(path.join(out, base, 'logo-link.txt'), 'utf8'), base).toBe('logo')
            expect(readFileSync(path.join(out, base, 'assets-link', 'logo.txt'), 'utf8'), base).toBe('logo')
            expect(readFileSync(path.join(out, base, 'brand.txt'), 'utf8'), base).toBe('brand')
        }
        expect(readFileSync(path.join(out, 'server/apps/web/.next/static/main-link.js'), 'utf8')).toBe('main')
        expect(readFileSync(path.join(out, 'static/_next/static/main-link.js'), 'utf8')).toBe('main')
        expect(sssb(app, 'check-server').status).toBe(0)
    })

    it('refuses a link out of the app, in public/ or in .next/static, and names it', () => {
        const { app, outside } = appAndOutside()
        const bad = path.join(app, 'public', 'secret.txt')
        link(bad, path.join(outside, 'secret.txt'))
        const refused = refusal(app, 'public/secret.txt')
        expect(refused.stderr).toContain(path.join(realpathSync(outside), 'secret.txt'))
        expect(existsSync(path.join(app, '.next', 'sssb-server'))).toBe(false)
        rmSync(bad)
        expect(sssb(app, 'package-server').status).toBe(0)

        link(path.join(app, '.next', 'static', 'chunks', 'secret.txt'), path.join(outside, 'secret.txt'))
        refusal(app, '.next/static/chunks/secret.txt')
    })

    it('refuses a link to a directory out of the app, one inside a linked directory, and a root that is a link', () => {
        const { app, outside } = appAndOutside()
        const dirLink = path.join(app, 'public', 'outside-dir')
        link(dirLink, path.join(outside, 'dir'))
        refusal(app, 'public/outside-dir')
        rmSync(dirLink)

        // A link inside a directory the app does own: followed one step at a time, so the second hop is judged too.
        link(path.join(app, 'shared', 'hop'), path.join(outside, 'secret.txt'))
        link(path.join(app, 'public', 'via'), path.join(app, 'shared'))
        refusal(app, 'public/via/hop')
        rmSync(path.join(app, 'public', 'via'))
        rmSync(path.join(app, 'shared'), { recursive: true })

        // A sibling whose name begins with the app's: not inside it.
        link(path.join(app, 'public', 'near.txt'), path.join(path.dirname(app), 'web2', 'secret.txt'))
        refusal(app, 'public/near.txt')
        rmSync(path.join(app, 'public', 'near.txt'))
        expect(sssb(app, 'package-server').status).toBe(0)

        rmSync(path.join(app, 'public'), { recursive: true })
        link(path.join(app, 'public'), outside)
        refusal(app, 'public')
    })

    it('refuses a build directory that is a link out of the app, and a link into the output it would empty', () => {
        const { app, root } = appAndOutside()
        expect(sssb(app, 'package-server').status).toBe(0)
        const zip = path.join(app, '.next', 'sssb-server', 'server.zip')
        const before = readFileSync(zip)

        link(path.join(app, 'public', 'previous'), path.join(app, '.next', 'sssb-server', 'static'))
        const emptied = sssb(app, 'package-server')
        expect(emptied.status).toBe(1)
        expect(emptied.stderr).toContain('inside the output directory')
        expect(emptied.stderr).toContain('public/previous')
        expect(readFileSync(zip).equals(before)).toBe(true)
        rmSync(path.join(app, 'public', 'previous'))

        // `.next` itself a link to somewhere else: what is under `.next/static` is not the app's.
        const moved = path.join(root, 'moved-next')
        renameSync(path.join(app, '.next'), moved)
        link(path.join(app, '.next'), moved)
        refusal(app, '.next/static')
    })

    it('refuses a dotenv file in public/ or .next/static, and a link to one, and publishes the names that only look like one', () => {
        const app = appWithBuild(HEALTHY_SERVER)
        // Names a dotenv rule must not catch.
        for (const name of ['.envrc', '.environment', 'env.txt', 'dev.env', '.well-known/.env-example.txt']) {
            write(path.join(app, 'public', name), 'fine')
        }
        expect(sssb(app, 'package-server').status).toBe(0)
        const out = path.join(app, '.next', 'sssb-server')
        for (const base of ['server/apps/web/public', 'static']) {
            expect(readFileSync(path.join(out, base, '.envrc'), 'utf8'), base).toBe('fine')
            expect(readFileSync(path.join(out, base, 'dev.env'), 'utf8'), base).toBe('fine')
            expect(readFileSync(path.join(out, base, '.well-known/.env-example.txt'), 'utf8'), base).toBe('fine')
        }
        const zip = path.join(out, 'server.zip')
        const before = readFileSync(zip)

        const refused = (file: string, label: string, expected: string) => {
            const result = sssb(app, 'package-server')
            expect(result.status, label).toBe(1)
            expect(result.stderr, label).toContain(expected)
            expect(result.stderr, label).toContain('a dotenv file')
            expect(readFileSync(zip).equals(before), label).toBe(true)
            rmSync(file, { recursive: true })
        }
        for (const name of ['.env', '.env.local', '.env.production', '.env.', '.ENV', '.Env.Local']) {
            const file = path.join(app, 'public', 'nested', name)
            write(file, 'SECRET=1')
            refused(file, name, `public/nested/${name} is named as a dotenv file`)
        }
        const built = path.join(app, '.next', 'static', 'chunks', '.env')
        write(built, 'SECRET=1')
        refused(built, '.next/static', '.next/static/chunks/.env is named as a dotenv file')

        // A link to one, whatever the link is called and wherever in the app the file is, even where nothing links out of the app.
        write(path.join(app, '.env.local'), 'SECRET=1')
        const named = path.join(app, 'public', 'config.txt')
        link(named, path.join(app, '.env.local'))
        refused(named, 'link to a dotenv file', 'public/config.txt links to')
        // A link named like one, to an ordinary file.
        const alias = path.join(app, 'public', '.env')
        link(alias, path.join(app, 'public', 'assets', 'logo.txt'))
        refused(alias, 'link named .env', 'public/.env is named as a dotenv file')
        // Through a linked directory.
        link(path.join(app, 'public', 'via'), path.join(app, 'shared-env'))
        write(path.join(app, 'shared-env', '.env.staging'), 'SECRET=1')
        refused(path.join(app, 'public', 'via'), 'directory link', 'public/via/.env.staging is named as a dotenv file')

        // A link in .next/static, a chain of two, and a root that is itself a link to one.
        const staticLink = path.join(app, '.next', 'static', 'chunks', 'cfg.js')
        link(staticLink, path.join(app, '.env.local'))
        refused(staticLink, '.next/static link', '.next/static/chunks/cfg.js links to')
        link(path.join(app, 'shared', 'hop'), path.join(app, '.env.local'))
        const chain = path.join(app, 'public', 'chain')
        link(chain, path.join(app, 'shared', 'hop'))
        refused(chain, 'chain', 'public/chain links to')
        rmSync(path.join(app, 'shared'), { recursive: true })

        // A dotenv file in the app that nothing in public/ or .next/static reaches stays out of every tree.
        expect(sssb(app, 'package-server').status).toBe(0)
        const published = readdirSync(out, { recursive: true }).map(String)
        expect(published.filter((file) => /^\.env(\..*)?$/is.test(path.basename(file)))).toEqual([])
        expect(published).toContain(path.join('static', 'assets', 'logo.txt'))
    })

    it('refuses a link to the repository, the build output or a credential file, and publishes what only looks like one', () => {
        const app = appWithBuild(HEALTHY_SERVER)
        const targets: Record<string, string> = {
            '.git/config': 'a',
            '.git/modules/x/HEAD': 'a',
            '.next/server/app.js': 'a',
            '.next/cache/fetch/entry': 'a',
            '.npmrc': 'a',
            '.netrc': 'a',
            'deploy/id_rsa': 'a',
            'deploy/server.pem': 'a',
            'deploy/tls.KEY': 'a',
            'deploy/store.p12': 'a',
            'deploy/Secrets.JSON': 'a',
            'infra/terraform.tfstate': 'a',
            'infra/prod.tfvars': 'a',
            '.aws/credentials': 'a',
            '.ssh/known_hosts': 'a',
            'vendor/lib/.git/config': 'a',
            '.yarnrc': 'a',
            '.yarnrc.yml': 'a',
            '.pypirc': 'a',
            '.git-credentials': 'a',
            '.pgpass': 'a',
            '.htpasswd': 'a',
            '.dockercfg': 'a',
            '.envrc': 'a',
            '.sentryclirc': 'a',
            '.terraformrc': 'a',
            '.dev.vars': 'a',
            'deploy/id_dsa': 'a',
            'deploy/id_ecdsa': 'a',
            'deploy/id_ed25519': 'a',
            'deploy/id_ed25519_sk': 'a',
            'deploy/id_rsa.bak': 'a',
            'deploy/AuthKey_ABC.p8': 'a',
            'deploy/store.pfx': 'a',
            'deploy/store.jks': 'a',
            'deploy/store.keystore': 'a',
            'deploy/putty.ppk': 'a',
            'deploy/vault.kdbx': 'a',
            'deploy/secret.json': 'a',
            'deploy/secrets.yml': 'a',
            'deploy/secrets.yaml': 'a',
            'deploy/secrets.toml': 'a',
            'deploy/secrets.txt': 'a',
            'deploy/service-account-prod.json': 'a',
            'deploy/application_default_credentials.json': 'a',
            'infra/terraform.tfstate.backup': 'a',
            'secrets/x': 'a',
            '.secrets/x': 'a',
            '.azure/x': 'a',
            'infra/cdk.out/x': 'a',
            '.data/x': 'a',
            'Local/.AWS/x': 'a',
            '.gnupg/pubring': 'a',
            '.kube/config': 'a',
            '.docker/config.json': 'a',
            '.terraform/providers/x': 'a',
            'cloud/credentials': 'a',
            'cloud/Credentials.json': 'a',
        }
        for (const [file, text] of Object.entries(targets)) write(path.join(app, file), text)
        const publicLink = (name: string) => path.join(app, 'public', name)
        expect(sssb(app, 'package-server').status).toBe(0)
        const zip = path.join(app, '.next', 'sssb-server', 'server.zip')
        const before = readFileSync(zip)
        // [where the link is, what it stands for, what the refusal calls it]
        const refusals: [string, string, string][] = [
            ...Object.keys(targets).map((file): [string, string, string] => [
                publicLink('l'),
                file,
                'public/l stands for',
            ]),
            [publicLink('l'), '.git', 'public/l stands for'],
            [publicLink('l'), '.next', 'public/l stands for'],
            [publicLink('l'), '.next/standalone', 'public/l stands for'],
            [publicLink('l'), '.next/server', 'public/l stands for'],
            [publicLink('l'), 'deploy', 'public/l/AuthKey_ABC.p8 stands for'],
            [publicLink('l'), '.ssh', 'public/l stands for'],
            [publicLink('l'), '.', 'public/l/.aws stands for'],
            [path.join(app, '.next', 'static', 'chunks', 'l'), '.git/config', '.next/static/chunks/l stands for'],
        ]
        for (const [at, target, expected] of refusals) {
            link(at, path.join(app, target))
            const result = sssb(app, 'package-server')
            expect(result.status, target).toBe(1)
            expect(result.stderr, target).toContain(expected)
            expect(readFileSync(zip).equals(before), target).toBe(true)
            rmSync(at)
        }

        // A chain to a denied file, and a link inside a directory that a link leads to.
        link(path.join(app, 'shared', 'hop'), path.join(app, '.git', 'config'))
        link(publicLink('chain'), path.join(app, 'shared', 'hop'))
        expect(sssb(app, 'package-server').stderr).toContain('public/chain stands for')
        rmSync(publicLink('chain'))
        link(publicLink('via'), path.join(app, 'shared'))
        expect(sssb(app, 'package-server').stderr).toContain('public/via/hop stands for')
        rmSync(publicLink('via'))
        rmSync(path.join(app, 'shared', 'hop'))

        // What a rule by name or by directory must leave alone.
        write(path.join(app, '.github/workflows/ci.yml'), 'ok')
        write(path.join(app, '.gitignore'), 'ok')
        write(path.join(app, 'node_modules/pkg/logo.svg'), 'ok')
        write(path.join(app, 'shared/monkey.txt'), 'ok')
        write(path.join(app, 'deploy/id_rsa.pub'), 'ok')
        write(path.join(app, 'shared/key-notes.txt'), 'ok')
        link(publicLink('ci.yml'), path.join(app, '.github/workflows/ci.yml'))
        link(publicLink('ignore.txt'), path.join(app, '.gitignore'))
        link(publicLink('logo.svg'), path.join(app, 'node_modules/pkg/logo.svg'))
        link(publicLink('monkey.txt'), path.join(app, 'shared/monkey.txt'))
        link(publicLink('id.pub'), path.join(app, 'deploy/id_rsa.pub'))
        link(publicLink('notes.txt'), path.join(app, 'shared/key-notes.txt'))
        link(publicLink('main.js'), path.join(app, '.next/static/chunks/main.js'))
        // A file put in public/ itself is the adopter's own act, whatever its name.
        write(publicLink('site.pem'), 'public certificate')
        write(publicLink('.npmrc'), 'registry')
        const packaged = sssb(app, 'package-server')
        expect(packaged.stderr).toBe('')
        expect(packaged.status).toBe(0)
        const out = path.join(app, '.next', 'sssb-server', 'static')
        for (const name of [
            'ci.yml',
            'ignore.txt',
            'logo.svg',
            'monkey.txt',
            'id.pub',
            'notes.txt',
            'main.js',
            'site.pem',
            '.npmrc',
        ]) {
            expect(existsSync(path.join(out, name)), name).toBe(true)
        }
    })

    it("judges the build output where .next really is, and a public/ that is a link as the adopter's own directory", () => {
        const app = appWithBuild(HEALTHY_SERVER)
        // `.next` moved into the app under another name, and linked back.
        write(path.join(app, 'build/next/server/app.js'), 'server')
        renameSync(path.join(app, '.next', 'static'), path.join(app, 'build', 'next', 'static'))
        renameSync(path.join(app, '.next', 'standalone'), path.join(app, 'build', 'next', 'standalone'))
        rmSync(path.join(app, '.next'), { recursive: true })
        link(path.join(app, '.next'), path.join(app, 'build', 'next'))
        for (const target of ['build/next/server/app.js', '.next/server/app.js', 'build/next/server']) {
            link(path.join(app, 'public', 'l'), path.join(app, target))
            const result = sssb(app, 'package-server')
            expect(result.status, target).toBe(1)
            expect(result.stderr, target).toContain('public/l stands for')
            rmSync(path.join(app, 'public', 'l'))
        }
        link(path.join(app, 'public', 'main-link.js'), path.join(app, 'build/next/static/chunks/main.js'))
        const served = sssb(app, 'package-server')
        expect(served.stderr).toBe('')
        expect(served.status).toBe(0)
        rmSync(path.join(app, 'public', 'main-link.js'))

        // `public` itself a link to a directory of the app: what is in it was put there, and a link in it is judged.
        write(path.join(app, 'assets-dir/ca.pem'), 'public certificate')
        write(path.join(app, 'assets-dir/logo.txt'), 'logo')
        write(path.join(app, 'vault/id_rsa'), 'private')
        renameSync(path.join(app, 'public'), path.join(app, 'public-moved'))
        link(path.join(app, 'public'), path.join(app, 'assets-dir'))
        expect(sssb(app, 'package-server').status).toBe(0)
        expect(readFileSync(path.join(app, '.next/sssb-server/static/ca.pem'), 'utf8')).toBe('public certificate')
        link(path.join(app, 'assets-dir', 'key-link'), path.join(app, 'vault', 'id_rsa'))
        const refused = sssb(app, 'package-server')
        expect(refused.status).toBe(1)
        expect(refused.stderr).toContain('public/key-link stands for')
        rmSync(path.join(app, 'assets-dir', 'key-link'))
        rmSync(path.join(app, 'public'))
        link(path.join(app, 'public'), path.join(app, 'build', 'next', 'server'))
        expect(sssb(app, 'package-server').stderr).toContain('public stands for')
    })

    it('refuses a link to nothing and a link that loops, and keeps the last good output when it refuses', () => {
        const app = appWithBuild(HEALTHY_SERVER)
        expect(sssb(app, 'package-server').status).toBe(0)
        const zip = path.join(app, '.next', 'sssb-server', 'server.zip')
        const before = readFileSync(zip)

        symlinkSync('nowhere.txt', path.join(app, 'public', 'dangling.txt'))
        const dangling = sssb(app, 'package-server')
        expect(dangling.status).toBe(1)
        expect(dangling.stderr).toContain('public/dangling.txt is a link to nothing')
        rmSync(path.join(app, 'public', 'dangling.txt'))

        // `public` itself, a link to nothing, is no reason to publish no public files.
        const publicDir = path.join(app, 'public')
        renameSync(publicDir, path.join(app, 'public-moved'))
        symlinkSync('nowhere', publicDir)
        const rootDangling = sssb(app, 'package-server')
        expect(rootDangling.status).toBe(1)
        expect(rootDangling.stderr).toContain('public is a link to nothing')
        rmSync(publicDir)
        renameSync(path.join(app, 'public-moved'), publicDir)

        link(path.join(app, 'public', 'assets', 'loop'), path.join(app, 'public'))
        const looped = sssb(app, 'package-server')
        expect(looped.status).toBe(1)
        expect(looped.stderr).toContain('public/assets/loop links back to a directory that holds it')

        expect(readFileSync(zip).equals(before)).toBe(true)
    })

    it('refuses a public that is not a directory, or a link to a file, before the output is touched', () => {
        const app = appWithBuild(HEALTHY_SERVER)
        expect(sssb(app, 'package-server').status).toBe(0)
        const zip = path.join(app, '.next', 'sssb-server', 'server.zip')
        const before = readFileSync(zip)
        const publicDir = path.join(app, 'public')
        renameSync(publicDir, path.join(app, 'public-moved'))
        write(publicDir, 'not a directory')
        const file = sssb(app, 'package-server')
        expect(file.status).toBe(1)
        expect(file.stderr).toContain('public is not a directory')
        expect(file.stderr).not.toContain('EISDIR')
        rmSync(publicDir)
        link(publicDir, path.join(app, 'public-moved', 'assets', 'logo.txt'))
        const linked = sssb(app, 'package-server')
        expect(linked.status).toBe(1)
        expect(linked.stderr).toContain('public is not a directory')
        expect(readFileSync(zip).equals(before)).toBe(true)
    })
})

describe('the stand-ins', () => {
    it('cover every variable the kit requires of a pg deployment with its optional ports at their defaults', () => {
        const snapshot = JSON.parse(
            readFileSync(path.join(ROOT, 'packages/kit/release-snapshots/required-env.json'), 'utf8'),
        )
        const given = Object.keys(standIns(3000))
        expect((snapshot.pg as string[]).filter((name) => !given.includes(name))).toEqual([])
    })
})

describe('sssb package-server --out', () => {
    it('refuses a directory that holds the app or overlaps the build, and one it did not write', () => {
        const app = appWithBuild(HEALTHY_SERVER)
        write(path.join(app, 'notes', 'keep.txt'), 'mine')
        symlinkSync('.next', path.join(app, 'alias'))
        // On a file system that ignores case, `.NEXT` is `.next`.
        if (existsSync(path.join(app, '.NEXT'))) {
            expect(sssb(app, 'package-server', '--out', '.NEXT/standalone/x').stderr).toContain('overlaps')
        }
        for (const [out, problem] of [
            ['.', 'holds the app itself'],
            ['..', 'holds the app itself'],
            ['.next', 'overlaps'],
            ['.next/standalone/out', 'overlaps'],
            ['.next/static', 'overlaps'],
            ['public', 'overlaps'],
            ['notes', 'did not write'],
            ['notes/keep.txt', 'is a file'],
            ['alias/standalone/x', 'overlaps'],
            ['PUBLIC', 'overlaps'],
            // A name that begins with two dots is inside the directory, not a step out of it.
            ['public/..x', 'overlaps'],
            ['.next/static/..x', 'overlaps'],
        ]) {
            const result = sssb(app, 'package-server', '--out', out)
            expect(result.status, out).toBe(1)
            expect(result.stderr, out).toContain(problem)
        }
        expect(readFileSync(path.join(app, 'notes', 'keep.txt'), 'utf8')).toBe('mine')
        expect(existsSync(path.join(app, '.next', 'standalone', 'apps', 'web', 'server.js'))).toBe(true)
        expect(sssb(app, 'package-server', '--out', 'dist-server').status).toBe(0)
        expect(sssb(app, 'package-server', '--out', 'dist-server').status).toBe(0)
        expect(sssb(app, 'package-server', '--out', '..dist-server').status).toBe(0)
    })
})

const alive = (pid: number) => {
    try {
        process.kill(pid, 0)
        return true
    } catch {
        return false
    }
}

async function until(condition: () => boolean, what: string) {
    for (let i = 0; i < 400 && !condition(); i++) await new Promise((resolve) => setTimeout(resolve, 25))
    if (!condition()) throw new Error(`timed out waiting for ${what}`)
}

describe('sssb check-server stops what it started', () => {
    it('kills a process run.sh left behind when it exited, and returns', () => {
        const app = appWithBuild('')
        const pidFile = path.join(app, 'orphan.pid')
        write(
            path.join(app, '.next/standalone/apps/web/server.js'),
            [
                "const child = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' })",
                `require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(child.pid))`,
                'process.exit(3)',
            ].join('\n'),
        )
        expect(sssb(app, 'package-server').status).toBe(0)
        const result = sssb(app, 'check-server', '--timeout', '20')
        expect(result.signal).toBeNull()
        expect(result.status).toBe(1)
        expect(result.stderr).toContain('the server exited before it answered (3)')
        expect(alive(Number(readFileSync(pidFile, 'utf8')))).toBe(false)
    })

    it('settles on the status of an answer whose body never ends, and stops the server', () => {
        const app = appWithBuild('')
        const pidFile = path.join(app, 'server.pid')
        write(
            path.join(app, '.next/standalone/apps/web/server.js'),
            [
                `require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid))`,
                "require('node:http').createServer((req, res) => { res.writeHead(200); res.write('x') })",
                '    .listen(Number(process.env.PORT), process.env.HOSTNAME)',
            ].join('\n'),
        )
        expect(sssb(app, 'package-server').status).toBe(0)
        const result = sssb(app, 'check-server', '--timeout', '20')
        expect(result.signal).toBeNull()
        expect(result.stdout).toContain('GET /api/health answered 200')
        expect(result.status).toBe(0)
        expect(alive(Number(readFileSync(pidFile, 'utf8')))).toBe(false)
    })

    it('kills the server and removes its directory when it is interrupted', async () => {
        const app = appWithBuild('')
        const pidFile = path.join(app, 'server.pid')
        write(
            path.join(app, '.next/standalone/apps/web/server.js'),
            [
                `require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid))`,
                'setInterval(() => {}, 1000)',
            ].join('\n'),
        )
        expect(sssb(app, 'package-server').status).toBe(0)
        const tmp = path.join(app, 'tmp')
        mkdirSync(tmp)
        const env: NodeJS.ProcessEnv = { ...process.env, TMPDIR: tmp }
        for (const key of Object.keys(env)) if (key.startsWith('VITEST')) delete env[key]
        const check = spawn(process.execPath, [SSSB, 'check-server', '--timeout', '60'], {
            cwd: app,
            env,
            stdio: 'ignore',
        })
        const exited = new Promise<number | null>((resolve) => check.on('exit', (code) => resolve(code)))
        await until(() => existsSync(pidFile), 'the server to start')
        const server = Number(readFileSync(pidFile, 'utf8'))
        expect(readdirSync(tmp)).toHaveLength(1)
        check.kill('SIGTERM')
        expect(await exited).toBe(143)
        await until(() => !alive(server), 'the server to be killed')
        expect(readdirSync(tmp)).toEqual([])
    })
})
