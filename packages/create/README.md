# @sssb/create

SSSB's generator. `pnpm create @sssb <dir>` writes a new workspace from SSSB's starter app, its `infra/` included, with
the workspace's config on SSSB's presets and a CI workflow calling SSSB's reusable checks. `@sssb/create/add-app` writes
a further app into an existing workspace, for `pnpm exec sssb add-app <slug>`. It is plain JavaScript with no
dependencies, because it runs before anything is installed.

```sh
pnpm create @sssb my-workspace
```

## Where the rules and the API are

- **The app guide**, the rules an app follows, a short core and topic files beside it: `.claude/sssb-guide.md` in the generated workspace, written by
  `pnpm exec sssb guide` (the package's source is `@sssb/kit/guide.md`). Rerun it after an upgrade.
- **The API index** of the framework the workspace installs: `node_modules/@sssb/kit/dist/api-index.md`, from an
  app's directory.
- **SSSB's docs at the installed version**:
  `https://github.com/safeinsights/sssb/blob/v<version>/docs/adopting.md`, with `<version>` this package's version.
