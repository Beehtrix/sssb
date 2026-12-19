# A server zip that follows pnpm's links cannot start

2026-12-18 · `feat/package-server` · safeinsights/sssb#107

Measured on the starter's standalone build (Next 16.4.6, pnpm's isolated linker), 2026-12-18:

- The standalone tree held 2,530 files and 158 links: `node_modules/next`, `react` and `react-dom` at the top, the
  app's own `node_modules/next`, pnpm's hoisting directory (`node_modules/.pnpm/node_modules/*`), and Next's hashed
  aliases for the server-external packages (`apps/starter/.next/node_modules/pg-<hash>`, `@aws-sdk/client-s3-<hash>`,
  `@electric-sql/pglite-<hash>`, `prettier-<hash>`, whose subpaths the chunks also require). 85 MB as it is.
- `cp -RL` of it (what CDK's zip of a directory does, reading each file through its links) is 222 MB, and its server
  dies before it listens: `Cannot find module` from `next/dist/shared/lib/constants.js` (`@swc/helpers` in one run),
  because `next`, copied to `apps/starter/node_modules/next`, no longer sits beside its dependencies.
- Placed as `sssb package-server` places them, the real-mode build is 2,622 files, 73.0 MB, zipped 24.8 MB, with no
  package nested: one copy of each, but the aliases' second copies.
- In pack and consume's generated workspace (installed from the packed tarballs), the real-mode build, packaging and
  check took 23.7 s together; the bundle was 2,108 files, 66.2 MB, zipped 22.9 MB, and `/api/health` answered 200.
- A real-mode `next build` needs every required variable (it failed with `CutoverPendingError` while collecting
  `/api/auth/org`'s configuration). With `sssb check-server`'s stand-ins it built in 35 s.
- Under `HOSTNAME=127.0.0.1` the real-mode server answered nothing: Next fetched `http://localhost:<port>/…` for each
  request Clerk's middleware rewrote and the fetch never completed. Under `0.0.0.0` `/api/health` answered 200 and the
  sign-in page 200, with every value a stand-in. `check-server` takes about 3.5 s.
