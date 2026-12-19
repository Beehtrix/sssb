# check-server binds loopback by name, and package-server refuses a link out of the app

2026-12-19 · `fix/server-tooling` · safeinsights/sssb#1015, safeinsights/sssb#1017

Two findings of the whole-branch review of the int-p2-wave2 branch, fixed together in `@sssb/tools`.

- **`check-server` listens on `localhost`, not `127.0.0.1`.** The issue proposed `127.0.0.1`, "unless the check needs
  otherwise". It does: on the starter's real-mode build (2026-12-19), `HOSTNAME=127.0.0.1` leaves `GET /api/health`
  unanswered (no answer within 8 s, with or without `NODE_OPTIONS=--dns-result-order=ipv4first`), the failure the
  2026-11-19 addendum of ADR-0001 records. `HOSTNAME=localhost` answers 200, and the socket is on loopback only: `[::1]` on the
  machine measured (Node 24, `localhost` resolving to `::1` first), `127.0.0.1` where it resolves there. So the check
  is asked at `localhost` too, and the stand-in `CLERK_AUTHORIZED_PARTIES` names that origin. What it gives up:
  the function's value (`0.0.0.0`) is no longer the one the check runs under. Next's startup output names
  `http://localhost:<port>` as its address under both, so the request path the check proves is the same. A `run.sh`
  that exports `HOSTNAME` replaces the check's value: one that exports `127.0.0.1` still fails the check (nothing
  answers), and one that exports `0.0.0.0` passes, as it would deploy (measured on the starter's build, 2026-12-19). A machine whose `localhost` resolves to an address family it cannot bind fails the
  check with the server's own error, which the report prints.
- **`package-server` refuses a link that leaves the app, and copies one that stays as a file.** `public/` and
  `.next/static` are read link by link (`packages/tools/src/server-package/assets.js`) before the output directory is
  touched. A link is followed only if its real path is the app's directory or under it (exact comparison of native real
  paths, so `apps/web2` is not inside `apps/web`), judged at every hop, the root of `public/` included. A link to
  nothing and a link back into a directory being read are refused too. Refused, not skipped: a skipped file ships an
  artifact that differs from the tree the adopter saw, and the file a link names is the one that was meant to be
  there. In-tree links are copied as the file or directory they stand for, never kept as links: the zip and the
  bucket hold none (the 2026-12-18 decision), and the bundle's links would mean nothing to S3.
- **The boundary is the app's directory, as the issue said, not the workspace.** A link in `public/` into a workspace
  package (`../../../node_modules/<pkg>/dist`, which pnpm resolves into the root's `.pnpm` store) is refused where it
  was followed before: such a file is the build machine's, not the app's, as the server tree's materialization argues
  for the same reason. Inside the app, anything counts, and a link into the output directory is refused before the
  directory is emptied.
- **Dotenv files in the asset trees are refused too** (safeinsights/sssb#1024, `fix/package-server-dotenv`). The server
  tree's materialization leaves `.env` and `.env.*` out silently wherever they are; the two asset trees published
  them, as they published a link to one. The rule is the same pattern (`DOTENV` in `materialize.js`, exported for the
  purpose), applied to a file's own name and, for a link, to the name of the file it finally stands for (the server
  tree tests the entry's name alone), so a link called anything to `.env.local` is caught, and so is a link called
  `.env` to an ordinary file. **The pattern ignores letter case** (changed here, for the server tree too): both reviews of this change found a
  `.ENV` or `.Env.local` published, and reasoned that on a file system that ignores case (macOS's, Windows's) such a
  file is the one a loader opening `.env.local` reads (not run here). **Refuse, not skip**, unlike the server tree: there the files are copies Next made from the app,
  which nobody put in the zip on purpose; here the adopter put the file in `public/`, a directory that is served to
  anyone, and what they need is to be told, not to have it quietly absent from a deploy they believe contains it. The
  refusal is whole and before `out` is emptied, like the links'. A name the pattern does not match (`.envrc`,
  `dev.env`, `.environment`) is published. `.env.example` and the like are refused as well: a file the adopter wants
  served under such a name renames it. A dotenv file in the app that nothing in `public/` or `.next/static` reaches
  stays where it was.
- **What the name rule does not see**, known and accepted: a hop of a link chain named like a dotenv file (only the
  first name and the final file's are tested), a hard link, a directory named `.env` (a Python virtual environment, say), and a secret under another name, `.env-production` and `.env~` included. A link from
  `public/` to another secret-bearing part of the app (`.git`, `.next/standalone`, a key file) is published too, since
  the boundary is the app's directory; safeinsights/sssb#1031 files the follow-up.
- **A link into the repository, the build output or a credential file is refused too** (safeinsights/sssb#1031,
  `fix/package-server-secret-links`). The boundary stays the app's directory (above), so a denylist covers what in the
  app must not be served. **Judged on what a link finally stands for** (the native real path, so a chain is followed),
  and on everything reached through a linked directory, never on what was put in `public/` itself: a file placed there
  is the adopter's own act, and a public certificate named `site.pem` is theirs to publish; a link is where the
  adopter's eye is not. A `public` or `.next/static` that is itself a link is the adopter's own directory under another
  path: its contents count as placed, and only where it leads, and any link inside it, are judged. Two rules, both on
  the target:
    - **By path, relative to the app:** anything under `.next` except `.next/static` (the standalone tree, the server's
      chunks with server-side values in them, the cache), judged where `.next` really is, so a `.next` that is a link
      into the app is no way round it; and any directory, at any depth and in any letter case, named `.git`, `.ssh`,
      `.aws`, `.azure`, `.gnupg`, `.kube`, `.docker`, `.terraform`, `.secrets`, `secrets`, `cdk.out` (CDK's output
      directory, where it stages what it deploys) or `.data` (SSSB's local world).
    - **By name, of the file it stands for, in any letter case:** `.npmrc`, `.yarnrc`, `.yarnrc.yml`, `.netrc`,
      `.pypirc`, `.git-credentials`, `.pgpass`, `.htpasswd`, `.dockercfg`, `.envrc`, `.sentryclirc`, `.terraformrc`,
      `.dev.vars`; `id_rsa`, `id_dsa`, `id_ecdsa`, `id_ed25519` and their `_sk` and suffixed forms, but not `*.pub`;
      `*.pem`, `*.key`, `*.p8`, `*.p12`, `*.pfx`, `*.jks`, `*.keystore`, `*.ppk`, `*.kdbx`; `credentials` and
      `credentials.json`; `service-account*.json` and `application_default_credentials.json`; `secret.*` and
      `secrets.*` (`json`, `yml`, `yaml`, `toml`, `txt`); `*.tfstate`, `*.tfvars` and their `.backup`. A public
      certificate that is a link is copied into `public/` under its own name instead; the message says so.
      Refused, as the rest are, whole and before `out` is emptied. Every directory name, every alternative of every
      pattern and each of these structural rules was removed in turn and a test failed. **Accepted gaps, explicit:** a link
      to `node_modules` is allowed (a package's assets are a legitimate thing to publish; its `.cache` is published with
      it); a link to source directories (`src`) is allowed, since source is not a credential, though it is not for the
      bucket either; a credential under any other name, a hard link, and a file or directory put in `public/` itself are
      not seen; the lists are the likely names, not all of them. A link from `public/` to an alias of something already
      inside `public/` is judged too, so `latest.pem -> certs/v2.pem` is refused though `certs/v2.pem` is published.
      **Not a defence against** a file swapped for a link while the command runs. Whether this denylist should instead be
      an allowlist (a link may stand only for something under `public/`, `.next/static` or a directory the app names) is
      open: it would close source, `node_modules` and the unlisted names at the cost of a setting, and it reverses the
      rule above that any link inside the app is copied; filed as safeinsights/sssb#1041.
