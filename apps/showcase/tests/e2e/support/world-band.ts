import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import path from 'node:path'

/**
 * The arithmetic of the worlds (./worlds.ts): where each one keeps its state, which port its server listens on, and what
 * that server is started with. Pure, and reading no environment, so the parallel runner (scripts/e2e-parallel.ts) can
 * use it whatever the caller's shell holds, where ./worlds.ts reads and checks the run's variables as it loads.
 */

/** The app's directory, whatever the working directory: this file is `<app>/tests/e2e/support/world-band.ts`. */
const APP_DIR = path.resolve(__dirname, '../../..')

/** At most this many worlds (0 to 7): each checkout's band of worker ports is this wide. */
export const MAX_WORLDS = 8

/**
 * Where world `index` keeps its state: the app's `.data` for world 0, as every server and every helper has always
 * assumed, and a directory under the system's temp directory for the others, named for this checkout so two checkouts'
 * runs never share one. Outside `.data`, so nothing that clears `.data` (a spec, a person) reaches another world.
 */
export function worldRootOf(index: number): string {
    if (index === 0) return path.join(APP_DIR, '.data')
    const checkout = createHash('sha256').update(APP_DIR).digest('hex').slice(0, 12)
    return path.join(tmpdir(), `sssb-e2e-${checkout}`, `world-${index}`)
}

/**
 * The origin of world `index`'s server: `base` itself for world 0, and for the others a port in a band of
 * MAX_WORLDS ports derived from `base`'s port, so each checkout (whose app port `@sssb/tools/ports` already derives)
 * has a band of its own: 10000 to 19999, clear of the app ports (3000-3599), contract Postgres (5439-5639), the custom
 * slots (20000-29999), Ladle (61000 and up) and the ports the OS hands out on its own (Linux from 32768, macOS from
 * 49152). The main checkout's 3000 and every derived 3200-3598 land on bands of their own: 14001 to 14007, and
 * 15601 up to 18791.
 */
export function worldOriginOf(base: string, index: number): string {
    if (index === 0) return base
    const url = new URL(base)
    url.port = String(10_000 + (Number(url.port) % 1250) * MAX_WORLDS + index)
    return url.origin
}

/** What a server of world `index` (1 and up) is started with: its port and its world, and a scheduler left alone. */
export function worldServerEnv(base: string, index: number): Record<string, string> {
    return { DEV_TICK_SECONDS: '', PORT: new URL(worldOriginOf(base, index)).port, APP_DATA_DIR: worldRootOf(index) }
}
