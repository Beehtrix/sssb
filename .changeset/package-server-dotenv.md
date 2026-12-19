---
'@sssb/tools': minor
---

### `sssb package-server` refuses a dotenv file in `public/` or `.next/static`, and a link to one

**Kind.** operator

**Action.** required

**What changed.** `sssb package-server` left `.env` and `.env.*` out of the server tree but published them from the
two asset trees: a file of that name in `public/` (or `.next/static`), or a link to one, went into the zip and the
assets bucket's files, where anyone can read it. It now refuses, naming the file, and leaves the previous output as it
was. The rule is the server tree's: the file's own name, and for a link the name of what it stands for, matched
against `.env` and `.env.*` in any letter case (the server tree's rule, now case-insensitive there too).

**To adopt.** Required only of an app whose `public/` or `.next/static` holds a file named `.env` or `.env.*` in any
letter case, `.env.example` included, or a link to one: there `sssb package-server` now fails with `dotenv file`, and
so does the deploy step that runs it. Remove the file, or rename it if it holds no environment and is meant to be
public (`env.example`).

**Now deletable.** A pipeline step that checks `public/` for `.env` files before `sssb package-server`. A step that
looks for other secrets there (`.envrc`, `.npmrc`, a private key) is not replaced: a file placed in `public/` is judged
by its dotenv name alone.
