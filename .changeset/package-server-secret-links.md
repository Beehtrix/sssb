---
'@sssb/tools': patch
---

### `sssb package-server` refuses a link from `public/` or `.next/static` into the repository, the build output or a credential file

**Kind.** operator

**Action.** optional

**What changed.** `sssb package-server` follows a link in `public/` or `.next/static` that stays inside the app and
publishes what it stands for to the assets bucket and the server zip. It now refuses such a link, naming it, when what
it stands for (or a file under a directory it stands for) is under `.next` outside `.next/static`, under a `.git`,
`.ssh`, `.aws`, `.azure`, `.gnupg`, `.kube`, `.docker`, `.terraform`, `secrets`, `cdk.out` or `.data` directory, or a file named like a credential: `.npmrc`,
`.netrc` and the like, private keys, `*.pem`, `*.key`, `*.p12` and other key stores, `credentials`, `secrets.*`,
Terraform state and variables. A file put in `public/` itself is not judged by this rule, and the previous output is
left as it was when the command refuses.

**To adopt.** Nothing, unless `sssb package-server` now fails with `stands for`: remove the link, or copy the file into
`public/` under its own name if it is meant to be public.

**Now deletable.** A pipeline step that checks `public/` for links into `.git`, `.next` or a file named like a
credential before `sssb package-server`. A step that checks for links to other parts of the app (source, `node_modules`) is
not replaced.
