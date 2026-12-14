import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

// PROBE, to be reverted: green at the version in the tree, red at the rehearsed release commit's version.
it('probe: the kit is at 0.27.0', () => {
    const pkg = JSON.parse(readFileSync(new URL('../../packages/kit/package.json', import.meta.url), 'utf8'))
    expect(pkg.version).toBe('0.27.0')
})
