import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
    MACHINE_UPLOAD_STAGED_EXPIRY_DAYS,
    MACHINE_UPLOAD_STAGED_PREFIX,
} from '../../packages/cdk/src/machine-upload-lifecycle.js'
import { PERSONAL_DATA_COPY_PREFIX } from '../../packages/cdk/src/personal-data-lifecycle.js'

/**
 * Two halves of one promise, in two packages that may not import each other (no SSSB package depends on another):
 * @sssb/kit has a machine caller's upload land under one prefix and keeps a confirmed one under another, and
 * @sssb/cdk's `SssbApp` expires what is left under the first (safeinsights/sssb#612). The rule must cover every staged
 * upload and nothing else that is stored.
 */
const kit = readFileSync(
    fileURLToPath(new URL('../../packages/kit/src/server-lib/machine-upload.ts', import.meta.url)),
    'utf8',
)
const constant = (name: string) => new RegExp(`const ${name} = '([^']+)'`).exec(kit)?.[1]

describe("the storage bucket's rule for uploads a machine never confirmed (safeinsights/sssb#612)", () => {
    it('covers the prefix the kit stages them under', () => {
        expect(constant('MACHINE_UPLOAD_STAGED_PREFIX')).toBe(MACHINE_UPLOAD_STAGED_PREFIX)
        expect(MACHINE_UPLOAD_STAGED_PREFIX.endsWith('/')).toBe(true)
        expect(MACHINE_UPLOAD_STAGED_EXPIRY_DAYS).toBe(2)
    })

    it('reaches no confirmed upload, nor anything else SSSB or the showcase stores', () => {
        const confirmed = constant('CONFIRMED_PREFIX')
        expect(confirmed).toBe('machine-uploads/')
        for (const other of [confirmed!, PERSONAL_DATA_COPY_PREFIX, 'personal-data-log/', 'exports/', 'attachments/']) {
            expect(other.startsWith(MACHINE_UPLOAD_STAGED_PREFIX), other).toBe(false)
            expect(MACHINE_UPLOAD_STAGED_PREFIX.startsWith(other), other).toBe(false)
        }
    })
})
