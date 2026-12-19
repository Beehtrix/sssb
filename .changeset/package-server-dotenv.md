---
'@sssb/tools': patch
---

### `sssb package-server` refuses a dotenv file in `public/` or `.next/static`, and a link to one

**Kind.** operator

**Action.** optional

**What changed.** `sssb package-server` left `.env` and `.env.*` out of the server tree but published them from the
two asset trees: a file of that name in `public/` (or `.next/static`), or a link to one, went into the zip and the
assets bucket's files, where anyone can read it. It now refuses, naming the file, and leaves the previous output as it
was. The rule is the server tree's: the file's own name, and for a link the name of what it stands for, matched
against `.env` and `.env.*` in any letter case (the server tree's rule, now case-insensitive there too).

**To adopt.** Nothing, unless `sssb package-server` now fails with `dotenv file`: remove the file from `public/`, or
rename it if it holds no environment (`.env.example` is refused too).

**Now deletable.** A pipeline step that checks `public/` for `.env` files before `sssb package-server`.
