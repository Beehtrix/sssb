import { existsSync } from 'node:fs'
import path from 'node:path'
import { expect } from 'vitest'
import { type PersonalTokenCap, parsePersonalTokenCap } from '../../core/personal-token-cap'
import { declaredPersonalTokenCap, SEAM_PERSONAL_TOKENS_WHERE } from '../../core/personal-token-cap-seam'
import type { CheckImpl } from './types'

/**
 * `personal-tokens`: every mint applies the cap the deployment declares on a person's live personal API tokens in a
 * team (`params.auth.personalTokens`, `config/params.ts`, which `SssbApp` checks at synth). The server and the static
 * demo read it from the identity seam's `personalTokens` (`../../core/personal-token-cap-seam.ts`), which the browser bundle
 * may import. So the check holds the two to one declaration, each one SSSB takes: at most SSSB's own cap of 25, and
 * `refuse` or `revoke-least-recently-used`. An app that declares neither passes: SSSB's own cap, refused past it.
 */
export const personalTokensCheck: CheckImpl = {
    tests: {
        "params.auth.personalTokens and the identity seam's personalTokens agree, and SSSB takes them": async ({
            appDir,
        }) => {
            const file = path.join(appDir, 'config/params.ts')
            const loaded = existsSync(file) ? ((await import(/* @vite-ignore */ file)) as ParamsModule) : {}
            expectCapsAgree(loaded.params?.auth?.personalTokens, () => declaredPersonalTokenCap())
        },
    },
}

/**
 * Fails unless `fromParams` (`params.auth.personalTokens`) and the seam's declaration, as `declared` reads it, parse to
 * one cap SSSB takes. Exported for the check's own test.
 */
export function expectCapsAgree(fromParams: unknown, declared: () => PersonalTokenCap): void {
    const parsed = parsePersonalTokenCap(fromParams, "config/params.ts's params.auth.personalTokens")
    expect(
        declared(),
        "config/params.ts's params.auth.personalTokens and the personalTokens export of " +
            `src/app-config/identity.ts differ: SssbApp checks the first, and every mint applies ` +
            `${SEAM_PERSONAL_TOKENS_WHERE}. Keep the declaration in config/personal-tokens.ts, and have both ` +
            "import it (SSSB's guide, topic `callers-and-tokens`)",
    ).toEqual(parsed)
}

interface ParamsModule {
    params?: { auth?: { personalTokens?: unknown } }
}
