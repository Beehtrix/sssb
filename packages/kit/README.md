# @sssb/kit

SSSB's framework: the ports and their adapters, authorization, the database layer, i18n, email, jobs, the framework's
screens and the conformance suite. An app is built on it and extends it only through the `@sssb/app-config/*` seam.

It ships TypeScript source (and, in `dist/`, the e2e helpers compiled and the API index): import it by a published subpath, a key of the `exports` map, never by
a path into the package.

```ts
import { authorize } from '@sssb/kit/authz/authorize'
import { withPortErrors } from '@sssb/kit/server-lib/route-respond'
```

## Where the rules and the API are

- **The app guide**, the rules an app follows, a short core and topic files beside it: `node_modules/@sssb/kit/src/guide.md` (`@sssb/kit/guide.md`). In a
  generated workspace `pnpm exec sssb guide` writes it to `.claude/sssb-guide.md`.
- **The API index**, every published subpath with the names it exports and one line each:
  `node_modules/@sssb/kit/dist/api-index.md`. Search it before opening a source file.
- **SSSB's docs at the installed version**, starting with the adopter guide:
  `https://github.com/safeinsights/sssb/blob/v<version>/docs/adopting.md`, with `<version>` this package's version.
