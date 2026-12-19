# What `check-server`'s HOSTNAME does on the starter's real-mode build

2026-12-19 · `fix/server-tooling` · safeinsights/sssb#1015

Measured on the starter's real-mode build (`next build` under `check-server`'s stand-ins, packaged by
`sssb package-server`), the packaged `server/`'s `run.sh` started by hand with each value, Node 24.21.0 on macOS, `curl -m 8` to the
host named, `GET /api/health`:

| `HOSTNAME`                                   | asked at    | listening on | `/api/health` |
| -------------------------------------------- | ----------- | ------------ | ------------- |
| `0.0.0.0`                                    | `127.0.0.1` | `*:port`     | 200           |
| `127.0.0.1`                                  | `127.0.0.1` | `127.0.0.1`  | no answer     |
| `127.0.0.1` (`--dns-result-order=ipv4first`) | `127.0.0.1` | `127.0.0.1`  | no answer     |
| `localhost`                                  | `localhost` | `[::1]`      | 200           |
| `localhost`                                  | `127.0.0.1` | `[::1]`      | no answer     |

A page route (`/`) answered 307 under the first three rows, so not every request goes unanswered, which fits the
2026-11-19 addendum of ADR-0001: the request Clerk's middleware rewrites is the one Next fetches over the network. Next's
startup output named `http://localhost:<port>` under `0.0.0.0` and `localhost`, and `http://127.0.0.1:<port>` under
`127.0.0.1`. So the check's value is `localhost`, and its own request goes to `localhost`: its client tries each
address `localhost` resolves to.

With `export HOSTNAME=127.0.0.1` added to that bundle's `run.sh`, `sssb check-server` failed (`nothing answered GET
/api/health within 25 s`); with `export HOSTNAME=0.0.0.0`, it answered 200.
