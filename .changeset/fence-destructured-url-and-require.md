---
'@sssb/eslint-plugin': minor
---

### `sssb/no-raw-request-origin` reads a destructured request URL, and the import fences a require under another name

**Kind.** seam

**Action.** optional

**What changed.** Two fences report forms they used to miss.

- `sssb/no-raw-request-origin` follows a `url` or `nextUrl` destructured from the request as it follows
  `request.url` and `request.nextUrl`: `const { url } = request` then `new URL(url).origin`,
  `export function GET({ nextUrl }: NextRequest)` then `nextUrl.origin`, a renamed or defaulted key
  (`{ nextUrl: u }`, `{ url = '' }`), and a `nextUrl` destructured in place (`{ nextUrl: { origin } }`). A route
  handler's first parameter counts in a route file, for a function the file exports under a verb's name.
- Every import fence (`sssb/no-unfenced-import`, the vendor bans, `sssb/no-path-into-kit`, and the rest) reads a require
  held under another name as `require(…)`: `const load = createRequire(import.meta.url); load('…')`,
  `createRequire` imported from `module` under another name, `const r = require; r('…')`, and `module.require('…')`.

**To adopt.** Your lint fails on this release only where a module already did what the fence forbids by one of these
forms: built an absolute URL or a redirect on a destructured request URL (build it on `publicOrigin(request)` from
`@sssb/kit/adapters/edge-headers` instead), or loaded a vendor SDK or code outside `src/` and `config/` through a
require under another name (load it as the guide says for the plain form).
