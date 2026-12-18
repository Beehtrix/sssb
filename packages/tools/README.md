# @sssb/tools

SSSB's tooling: the `sssb` command line (`pnpm exec sssb doctor`, `guide`, `check-fences`, `add-app`, and the rest), the
Next, Vite and Vitest presets, the tsconfig base an app extends, and helpers any workspace package may import. It is
plain JavaScript that Node loads directly, and it depends on no other SSSB package: it reaches `@sssb/kit` only from
the app's own directory.

```js
// vitest.config.ts of the workspace root
import { workspaceAppProjects } from '@sssb/tools/vitest'
```

## Where the rules and the API are

- **The app guide**, the rules an app follows, a short core and topic files beside it: `.claude/sssb-guide.md` in a generated workspace, written by
  `pnpm exec sssb guide` (the package's source is `@sssb/kit/guide.md`).
- **`pnpm exec sssb --help`** lists the commands; each helper is an `exports` entry of this package with a `.d.ts`.
- **SSSB's docs at the installed version**:
  `https://github.com/safeinsights/sssb/blob/v<version>/docs/adopting.md`, with `<version>` this package's version.
