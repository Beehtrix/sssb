---
'@sssb/tools': patch
---

### `sssb clear-second-factor-records` removes the key 0.32.0 and 0.33.0 wrote into Clerk users

**Kind.** operator

**Action.** optional

**What changed.** 0.32.0 and 0.33.0 wrote `sssbSecondFactorsSeen` into Clerk users' private metadata. 0.33.0 also swept
every user of the instance, another product's included on a shared instance. This release stops reading it. The new
command removes that key, and only that key, leaving the rest of each user's metadata as it is.

- It is a dry run unless you pass `--apply`, and it says which in its header, with whether the key is a development
  (`sk_test_`) or production (`sk_live_`) one.
- By default it reads only the users you name, `--user <id>` (repeatable) or `--users-file <path>` (one Clerk user id
  per line), since Clerk's user list cannot filter by metadata. It reads every user of the instance only with
  `--all-users`. Use that only on an instance no other product shares.
- It logs each user that holds the key by Clerk user id, with the recorded time and factors, never an address or a
  name. `--log <file>` appends a JSON line per user and a summary.
- Each call has a timeout. A rate limit or a server error is retried, and a refused key stops the run. A user it could
  not clear makes it exit 1. A whole-instance run that stops names the `--offset` to resume from.

**To adopt.** Only if you ran 0.32.0 or 0.33.0 against a Clerk instance. Run it first without `--apply` and read what
it would remove:

```sh
CLERK_SECRET_KEY=sk_test_... pnpm exec sssb clear-second-factor-records --users-file ids.txt --log clear.jsonl
CLERK_SECRET_KEY=sk_test_... pnpm exec sssb clear-second-factor-records --users-file ids.txt --log clear.jsonl --apply
```
