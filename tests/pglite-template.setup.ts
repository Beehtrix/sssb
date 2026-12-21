import { openAsBlob } from 'node:fs'
import { inject } from 'vitest'

// The run's pglite template (./pglite-template.global.ts), as a Blob backed by its file, so a file's heap holds none of
// it until a pglite opens on nothing. A project without the global setup provides none, and its pglites run `initdb` as
// before. Set on the registered symbol the kit reads it from (packages/kit/src/adapters/fake/pglite-template.ts), which
// a file here may not import: packages/kit/src/adapters/fake/pglite-template.test.ts fails if the kit finds nothing.
const templateFile = inject('pgliteTemplate')
const key = Symbol.for('sssb.pgliteTemplate')
const store = globalThis as { [key]?: () => Blob }
if (templateFile === undefined) {
    delete store[key]
} else {
    const template = await openAsBlob(templateFile)
    store[key] = () => template
}
