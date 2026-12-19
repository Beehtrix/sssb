# The CSP spec's script-level nonce check runs on the production build only

2026-12-19 · `fix/csp-spec-dev-server` · safeinsights/sssb#997

`apps/showcase/tests/e2e/csp.spec.ts` failed under `next dev`, the e2e step of `pnpm verify`, while CI's production
build passed. Captured under `next dev` (2026-12-19), its first test failed at the check that every `<script>` carries
the request's nonce, on two scripts the dev server adds:

- `_next/static/chunks/[turbopack]_browser_dev_hmr-client_hmr-client_ts_….js`, nonce `""`;
- an empty inline script, nonce `""`.

The test never reached its violation check. The hydration test, which watches the same page under `next dev`, saw no
violation: `'strict-dynamic'` lets the nonced scripts load the dev server's.

## What was decided

- **Split the test, and skip only the script-level check under `next dev`.** The first test now checks the policy's
  header, that a second request gets another nonce, and that the policy refuses nothing, under `next dev` and the
  production build alike. A new test, "every script the server rendered carries the nonce", runs only where
  `E2E_BUILD=1` (`test.skip(!production, …)`), which is CI's e2e. So the violation check now runs under `next dev`
  too, which it never reached before.
- **Rejected: tolerating the dev server's scripts by name.** The HMR client's chunk name is Turbopack's and changes
  between Next releases, and the empty inline script names nothing to match. A filter on them would rot silently, and
  under it the dev run would prove nothing a production build does not prove better.
- The recipe (`docs/recipes/csp.md`) says the same to an app that copies the spec.

## Consequences

- `next dev`: 3 passed, 1 skipped (measured 2026-12-19). The production build, CI's, runs all four.
