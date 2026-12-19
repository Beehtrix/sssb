// THE FENCE PROBES `sssb check-fences` lints through an app's real, composed config: one virtual file per zone, at a
// path relative to the app, whose code every fence the preset applies there must report. Nothing is written to
// disk. Positive probes, bar one: the file a lint-exceptions.mjs entry names must NOT report (check-fences.js, step
// 3), since the app declared it exempt. Otherwise an app that bans MORE than the preset (a vendor SDK in its own real
// adapters, say) is tightening a fence, not loosening one, and check-fences leaves it alone.
//
// SSSB's own repository runs the same probes through its root config (tests/lint/check-fences.test.ts), so a probe
// that stops matching what the preset enforces fails there first.

/** The name every probe file carries, so it can never be a file the app has. */
export const PROBE = '__sssb_fence_probe__'

const IMPORTS_VENDOR = "import { S3Client } from '@aws-sdk/client-s3'\nexport const client = S3Client\n"
const LOADS_VENDOR = "export const load = () => import('@aws-sdk/client-s3')\n"
const READS_ENV = 'export const region = process.env.AWS_REGION\n'
const TAKES_RAW_DB = 'export const load = (db) => db.getDb()\n'
const READS_ORIGIN =
    "export const from = (request) => request.headers.get('X-Forwarded-For')\n" +
    'export const origin = (request) => new URL(request.url).origin\n' +
    "export const back = (request) => { const u = request.nextUrl.clone(); u.pathname = '/x'; return Response.redirect(u) }\n"
// A module of the app outside src/ and config/, where the fences do not hold, and one under a vendor carve-out.
const IMPORTS_UNFENCED = `import { raw } from '../../lib/${PROBE}'\nexport { raw }\nexport const deploy = () => import('../../infra/${PROBE}')\n`
const IMPORTS_KIT_REAL =
    "import { createS3Storage } from '@sssb/kit/adapters/real/s3-storage'\nexport const s3 = createS3Storage\n"
const SCREEN =
    'export const Card = () => <p>Saved to the edge</p>\nexport const Save = () => <button aria-label="Save">x</button>\n'

// One form to a file, each a form the fences once missed, so each is seen to report on its own: a request's `url` or
// `nextUrl` destructured (safeinsights/sssb#588), and a require held under another name (safeinsights/sssb#589).
const UNFENCED_AT = `'../../lib/${PROBE}'`
const VENDOR_AT = "'@aws-sdk/client-s3'"
const CREATE_REQUIRE = "import { createRequire } from 'node:module'\nconst load = createRequire(import.meta.url)\n"
const singleForm = (path, code, rule) => ({ path, code, fires: [rule] })
/** @type {Probe[]} */
const SINGLE_FORM_PROBES = [
    singleForm(
        `src/domain/${PROBE}url.ts`,
        'export const origin = (request) => { const { url } = request; return new URL(url).origin }\n',
        'sssb/no-raw-request-origin',
    ),
    singleForm(
        `src/domain/${PROBE}nexturl.ts`,
        'export const origin = (request) => { const { nextUrl: { origin } } = request; return origin }\n',
        'sssb/no-raw-request-origin',
    ),
    singleForm(
        `src/app/api/${PROBE}/url/route.ts`,
        'export function GET({ url }) { return new URL(url).origin }\n',
        'sssb/no-raw-request-origin',
    ),
    singleForm(
        `src/app/api/${PROBE}/next-url/route.ts`,
        'export function GET({ nextUrl }) { return nextUrl.origin }\n',
        'sssb/no-raw-request-origin',
    ),
    // The audit list's check un-awaited under `!`, a form TypeScript does not flag (safeinsights/sssb#1012).
    singleForm(
        `src/domain/${PROBE}audit-list-check.ts`,
        "import { canReadAuditList } from '@sssb/kit/server-lib/audit-list'\nexport const hidden = (user) => !canReadAuditList(user)\n",
        'sssb/await-audit-list-check',
    ),
    singleForm(
        `src/domain/${PROBE}require.ts`,
        `${CREATE_REQUIRE}export const raw = load(${UNFENCED_AT})\n`,
        'sssb/no-unfenced-import',
    ),
    singleForm(
        `src/domain/${PROBE}bare-require.ts`,
        `const r = require\nexport const raw = r(${UNFENCED_AT})\n`,
        'sssb/no-unfenced-import',
    ),
    singleForm(
        `src/domain/${PROBE}module-require.ts`,
        `export const raw = module.require(${UNFENCED_AT})\n`,
        'sssb/no-unfenced-import',
    ),
    singleForm(
        `src/domain/${PROBE}require-vendor.ts`,
        `${CREATE_REQUIRE}export const sdk = () => load(${VENDOR_AT})\n`,
        'sssb/no-dynamic-vendor-import',
    ),
]

/**
 * @typedef {{ path: string, code: string, fires: string[] }} Probe
 * `fires` lists the sssb/* rules that must each report at least once.
 * @type {Probe[]}
 */
export const PROBES = [
    {
        path: `src/domain/${PROBE}.ts`,
        code:
            `${IMPORTS_VENDOR}${LOADS_VENDOR}${READS_ENV}${TAKES_RAW_DB}${IMPORTS_KIT_REAL}${READS_ORIGIN}` +
            "import { kv } from '@/adapters/real/kv'\nexport { kv }\n" +
            "import { Inter } from 'next/font/google'\nexport const font = Inter\n" +
            "export const suite = () => import('../../node_modules/@sssb/kit/src/testing/conformance/suite')\n" +
            IMPORTS_UNFENCED,
        fires: [
            'sssb/no-unfenced-import',
            'sssb/no-path-into-kit',
            'sssb/no-vendor-import',
            'sssb/no-dynamic-vendor-import',
            'sssb/no-process-env',
            'sssb/no-raw-db-handle',
            'sssb/no-real-adapter-import',
            'sssb/no-kit-real-adapter-import',
            'sssb/no-next-font-google',
            'sssb/no-raw-request-origin',
        ],
    },
    {
        path: `config/${PROBE}.ts`,
        code: `${IMPORTS_VENDOR}${READS_ENV}${TAKES_RAW_DB}${READS_ORIGIN}${IMPORTS_KIT_REAL}${IMPORTS_UNFENCED}`.replaceAll(
            '../../',
            '../',
        ),
        fires: [
            'sssb/no-vendor-import',
            'sssb/no-process-env',
            'sssb/no-raw-db-handle',
            'sssb/no-raw-request-origin',
            'sssb/no-kit-real-adapter-import',
            'sssb/no-unfenced-import',
        ],
    },
    {
        path: `src/app/api/${PROBE}/route.ts`,
        code: `${IMPORTS_VENDOR}${READS_ENV}${TAKES_RAW_DB}${IMPORTS_KIT_REAL}${READS_ORIGIN}${IMPORTS_UNFENCED.replaceAll('../../', '../../../../')}`,
        fires: [
            'sssb/no-unfenced-import',
            'sssb/no-vendor-import',
            'sssb/no-process-env',
            'sssb/no-raw-db-handle',
            'sssb/no-kit-real-adapter-import',
            'sssb/no-raw-request-origin',
        ],
    },
    {
        path: `src/app/${PROBE}.tsx`,
        code: SCREEN,
        fires: ['sssb/no-jsx-literals', 'sssb/no-literal-a11y-copy'],
    },
    {
        path: `src/components/${PROBE}.tsx`,
        code: `${SCREEN}${READS_ENV}${TAKES_RAW_DB}${IMPORTS_KIT_REAL}`,
        fires: [
            'sssb/no-jsx-literals',
            'sssb/no-literal-a11y-copy',
            'sssb/no-process-env',
            'sssb/no-raw-db-handle',
            'sssb/no-kit-real-adapter-import',
        ],
    },
    {
        path: `src/demo-static/${PROBE}.tsx`,
        code: SCREEN,
        fires: ['sssb/no-jsx-literals'],
    },
    // A route's or a screen's test keeps the tenancy ban; any test keeps the mkdtemp ban, and any test in src/ the ban
    // on a static import of SSSB's real adapters.
    {
        path: `src/components/${PROBE}.test.tsx`,
        code: `${TAKES_RAW_DB}import { mkdtempSync } from 'node:fs'\nexport const dir = mkdtempSync('x')\n${IMPORTS_KIT_REAL}`,
        fires: ['sssb/no-raw-db-handle', 'sssb/no-direct-mkdtemp', 'sssb/no-kit-real-adapter-import'],
    },
    {
        path: `tests/e2e/${PROBE}.spec.ts`,
        code: `import { mkdtempSync } from 'node:fs'\nexport const dir = mkdtempSync('x')\n${IMPORTS_VENDOR}`,
        fires: ['sssb/no-direct-mkdtemp', 'sssb/no-vendor-import'],
    },
    // The registry and the fakes keep the vendor and process.env bans, load real/ only through the registry's
    // import(), and never import SSSB's real adapters.
    {
        path: `src/adapters/fake/${PROBE}.tsx`,
        code:
            `${IMPORTS_VENDOR}${LOADS_VENDOR}${READS_ENV}` +
            "import { kv } from '../real/kv'\nimport { form } from '@sssb/kit/adapters/real/sign-in-form'\n" +
            "export { kv, form }\nexport const loadReal = () => import('../real/kv')\n" +
            'export const Save = () => <button aria-label="Save">x</button>\n',
        fires: [
            'sssb/no-vendor-import',
            'sssb/no-dynamic-vendor-import',
            'sssb/no-process-env',
            'sssb/no-static-real-adapter-import',
            'sssb/no-kit-real-adapter-import',
            'sssb/no-dynamic-real-adapter-import',
            'sssb/no-literal-a11y-copy',
            'sssb/no-jsx-literals',
        ],
    },
    // An app's real adapter may import its vendor and read its own configuration, but never the run mode.
    {
        path: `src/adapters/real/${PROBE}.tsx`,
        code:
            'export const mode = process.env.APP_MODE\n' +
            "import { Inter } from 'next/font/google'\nexport const font = Inter\n" +
            'export const Save = () => <button aria-label="Save">Save</button>\n',
        fires: [
            'sssb/no-run-mode-env',
            'sssb/no-next-font-google',
            'sssb/no-literal-a11y-copy',
            'sssb/no-jsx-literals',
        ],
    },
    ...SINGLE_FORM_PROBES,
]

// A WORKSPACE PACKAGE'S probes (the package preset, ./package-config.js): every file of the package is fenced, so the
// probes sit at its root, in its src/, in a directory nobody names and in an `adapters/real/`, which a package does not
// get as an app does. A path beside the package, and a module that loads one of its tests, are the edge's findings.
const BESIDE_PACKAGE = `'../../${PROBE}'`
/** @type {Probe[]} */
export const PACKAGE_PROBES = [
    {
        path: `src/${PROBE}.ts`,
        code:
            `${IMPORTS_VENDOR}${LOADS_VENDOR}${READS_ENV}${TAKES_RAW_DB}${IMPORTS_KIT_REAL}${READS_ORIGIN}` +
            "import { Inter } from 'next/font/google'\nexport const font = Inter\n" +
            "export const suite = () => import('../node_modules/@sssb/kit/src/testing/conformance/suite')\n" +
            `import { raw } from ${BESIDE_PACKAGE}\nexport { raw }\n`,
        fires: [
            'sssb/no-unfenced-import',
            'sssb/no-path-into-kit',
            'sssb/no-vendor-import',
            'sssb/no-dynamic-vendor-import',
            'sssb/no-process-env',
            'sssb/no-raw-db-handle',
            'sssb/no-kit-real-adapter-import',
            'sssb/no-next-font-google',
            'sssb/no-raw-request-origin',
        ],
    },
    {
        path: `${PROBE}.mjs`,
        code: `${IMPORTS_VENDOR}${READS_ENV}${TAKES_RAW_DB}${READS_ORIGIN}`,
        fires: ['sssb/no-vendor-import', 'sssb/no-process-env', 'sssb/no-raw-db-handle', 'sssb/no-raw-request-origin'],
    },
    {
        path: `lib/${PROBE}/index.cts`,
        code: `${IMPORTS_VENDOR}${READS_ENV}${TAKES_RAW_DB}${IMPORTS_KIT_REAL}`,
        fires: [
            'sssb/no-vendor-import',
            'sssb/no-process-env',
            'sssb/no-raw-db-handle',
            'sssb/no-kit-real-adapter-import',
        ],
    },
    {
        path: `src/adapters/real/${PROBE}.ts`,
        code: `${IMPORTS_VENDOR}${LOADS_VENDOR}${READS_ENV}`,
        fires: ['sssb/no-vendor-import', 'sssb/no-dynamic-vendor-import', 'sssb/no-process-env'],
    },
    {
        path: `src/${PROBE}.test.ts`,
        code: `import { mkdtempSync } from 'node:fs'\nexport const dir = mkdtempSync('x')\n${IMPORTS_VENDOR}${IMPORTS_KIT_REAL}`,
        fires: ['sssb/no-direct-mkdtemp', 'sssb/no-vendor-import', 'sssb/no-kit-real-adapter-import'],
    },
    singleForm(`src/${PROBE}relay.ts`, `export { helper } from './${PROBE}.test'\n`, 'sssb/no-unfenced-import'),
    // The package's root output, which the preset ignores, and a root tool config, which it spares process.env.
    singleForm(`src/${PROBE}dist.ts`, `export { raw } from '../dist/${PROBE}'\n`, 'sssb/no-unfenced-import'),
    singleForm(`src/${PROBE}config.ts`, `export { raw } from '../${PROBE}.config'\n`, 'sssb/no-unfenced-import'),
    // ...which may read process.env, and nothing else the preset fences.
    { path: `${PROBE}.config.ts`, code: TAKES_RAW_DB, fires: ['sssb/no-raw-db-handle'] },
    singleForm(
        `src/${PROBE}require.ts`,
        `${CREATE_REQUIRE}export const raw = load(${BESIDE_PACKAGE})\n`,
        'sssb/no-unfenced-import',
    ),
    singleForm(
        `src/${PROBE}require-vendor.ts`,
        `${CREATE_REQUIRE}export const sdk = () => load(${VENDOR_AT})\n`,
        'sssb/no-dynamic-vendor-import',
    ),
    singleForm(
        `src/${PROBE}url.ts`,
        'export const origin = (request) => { const { url } = request; return new URL(url).origin }\n',
        'sssb/no-raw-request-origin',
    ),
]

/**
 * The probes an app's OWN vendor list adds (`sssb.vendors`): for each entry, a module in src/domain that imports a
 * package the entry names, once by a declaration and once by import(), and both vendor rules must report it. The
 * composed config's options are already compared with the preset's (check-fences.js, step 1); this holds what the
 * rules DO with the app's list, both halves of the ban alike.
 * @param {readonly string[]} vendors entries already checked by loadAppVendors
 * @returns {Probe[]}
 */
export function vendorProbes(vendors) {
    return vendors.map((vendor, index) => {
        const specimen = vendor.endsWith('/*') ? `${vendor.slice(0, -1)}${PROBE}` : vendor
        return {
            path: `src/domain/${PROBE}vendor${index}.ts`,
            code:
                `import * as vendor from '${specimen}'\nexport { vendor }\n` +
                `export const load = () => import('${specimen}')\n`,
            fires: ['sssb/no-vendor-import', 'sssb/no-dynamic-vendor-import'],
        }
    })
}

/** What a module named in lint-exceptions.mjs is linted with: the act the exception lets through. */
export const EXCEPTION_PROBE_CODE = TAKES_RAW_DB
