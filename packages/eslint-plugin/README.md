# @sssb/eslint-plugin

SSSB's lint fences as one ESLint plugin: every `sssb/*` rule, the `configs.app({ root })` preset an app composes with
its own config, `configs.package({ root })` for a package of your own in the workspace, and the probes
`pnpm exec sssb check-fences` runs through that composed config. It is plain JavaScript that ESLint loads directly.

```js
// eslint.config.mjs
import { join } from 'node:path'
import sssb from '@sssb/eslint-plugin'

export default [...(await sssb.configs.app({ root: join(import.meta.dirname, 'apps/*') }))]
```

## Where the rules and the API are

- **The app guide**, which says what each fence protects and how to satisfy it: `.claude/sssb-guide.md` in a generated
  workspace, written by `pnpm exec sssb guide` (the package's source is `@sssb/kit/guide.md`).
- **`pnpm exec sssb check-fences`** fails an app whose composed config weakens a fence.
- **SSSB's docs at the installed version**:
  `https://github.com/safeinsights/sssb/blob/v<version>/docs/adopting.md`, with `<version>` this package's version.
