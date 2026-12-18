import { db as deploymentDb, isSimulated } from '../adapters/index'
import { databaseReplayStore, type InProcessReplayStore, type WebhookReplayStore } from './replay-store'

/**
 * Which replay store a verifier in this directory claims through (./replay-store.ts says what a claim is): the route's
 * own when it passed one, else this process's in simulated mode and the deployment's database in real mode. Apart from
 * the store module because it reads SSSB's adapter registry, which only the server loads; the store module, published,
 * is loaded by the isolation proofs too.
 */

/** The deployment's database store, built once per process, so its prune count runs across requests. */
let deploymentStore: WebhookReplayStore | undefined

/** What a verifier's claim came to: whether the key was free, and how to release it. */
export interface ReplayClaim {
    claimed: boolean
    release: () => Promise<void>
}

/**
 * A verifier's claim of `key`: through `store` when the route passed one, else through `inProcess` in simulated mode
 * (at `nowMs`, the instant its freshness check used) and through the deployment's database in real mode. For the
 * verifiers in this directory; a route passes a store, never calls this.
 */
export async function claimReplay(params: {
    store: WebhookReplayStore | undefined
    inProcess: InProcessReplayStore
    key: string
    expiresAtMs: number
    nowMs: number
}): Promise<ReplayClaim> {
    const { inProcess, key, expiresAtMs, nowMs } = params
    if (!params.store && isSimulated) {
        return {
            claimed: inProcess.claimAt(key, expiresAtMs, nowMs),
            release: async () => inProcess.release(key),
        }
    }
    const store = params.store ?? (deploymentStore ??= databaseReplayStore(deploymentDb))
    return {
        claimed: await store.claim(key, expiresAtMs),
        release: async () => {
            await store.release(key)
        },
    }
}
