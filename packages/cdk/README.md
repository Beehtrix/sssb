# @sssb/cdk

SSSB's deployment construct: `SssbApp`, an app's server, migrator, database and CDN, composed inside your own CDK
stack. It is plain JavaScript that never depends on `@sssb/kit`; it reaches the kit only from the app's own directory.

```ts
// apps/<app>/infra/app.ts
import { SssbApp } from '@sssb/cdk'

new SssbApp(stack, 'Default', { appDir, slug, params, environment, production })
```

## Where the rules and the API are

- **The app guide**, including what a deployment must set: `.claude/sssb-guide.md` in a generated workspace, written by
  `pnpm exec sssb guide` (the package's source is `@sssb/kit/guide.md`). The workspace's cutover checklist lists what
  needs real credentials.
- **The construct's props** are typed in this package's `.d.ts` files.
- **SSSB's docs at the installed version**:
  `https://github.com/safeinsights/sssb/blob/v<version>/docs/adopting.md`, with `<version>` this package's version.
