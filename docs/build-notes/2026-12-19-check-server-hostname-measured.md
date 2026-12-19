# What `check-server`'s HOSTNAME does on the starter's real-mode build

2026-12-19 · `fix/server-tooling` · safeinsights/sssb#1015

Measured on the starter's real-mode build (`next build` under `check-server`'s stand-ins, packaged by
`sssb package-server`), the unpacked `run.sh` started by hand with each value, Node 24.21.0 on macOS, `curl` to the
host named, `GET /api/health`:

| `HOSTNAME`                                   | asked at    | listening on | `/api/health` |
| -------------------------------------------- | ----------- | ------------ | ------------- |
| `0.0.0.0`                                    | `127.0.0.1` | `*:port`     | 200           |
| `127.0.0.1`                                  | `127.0.0.1` | `127.0.0.1`  | no answer     |
| `127.0.0.1` (`--dns-result-order=ipv4first`) | `127.0.0.1` | `127.0.0.1`  | no answer     |
| `localhost`                                  | `localhost` | `[::1]`      | 200           |
| `localhost`                                  | `127.0.0.1` | `[::1]`      | refused       |

A page route (`/`) answered 307 under the first two, so the hang is the proxied request Clerk's middleware rewrites, as
the 2026-11-19 addendum of ADR-0001 says, not every request. So the check's value is `localhost`, and its own request
goes to `localhost`: its client tries each address `localhost` resolves to.
