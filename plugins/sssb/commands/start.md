---
description: Your first day on a generated app - take out the generated Items example, put in your own world, make the gates green
argument-hint: <what the product is, and its first customers, teams and people>
---

Set up a freshly generated app for: $ARGUMENTS

**The app** is the directory the workspace root `package.json` lists in `sssb.apps` (with more than one, the one the
request names, or ask). Paths below are relative to that directory; run `pnpm` scripts from the workspace root. Read
the workspace's `CLAUDE.md` and the app guide it imports first.

1. **Read the Items slice before taking it out.** It is the generated app's worked example of every rule: a tenant
   table with row-level security (`src/app-config/db/migrations/1001_items.ts`, its keyset index
   `src/app-config/db/migrations/1002_items_keyset_index.ts`), its isolation proofs (`src/app-config/db/rls-proofs.ts`), a paged and authorized
   route (`src/app/api/items/route.ts`), a card (`src/components/items-card.tsx`) and its glue
   (`src/app/[locale]/(protected)/dashboard/dashboard-glue.tsx`). Keep what you need of it in mind, or in notes: once
   removed it is readable only in SSSB's repository at the commit your workspace pins.
2. **Take Items out** (its migrations, its entry in the personal-data inventory `src/app-config/personal-data.ts`, and
   the rest) from the app's directory: `pnpm exec sssb remove-items --drop-migrations --dry-run`, read what it
   will change, then `pnpm exec sssb remove-items --drop-migrations`, and delete the local data (`.data`) it names.
   `--drop-migrations` is right only for a database that never ran Items' migrations, which is true of a workspace just
   generated; without it the migrations and the table stay, registered.
3. **Replace the seed world** in `src/seed/index.ts` with the product's own, rather than adding to it (every sign-in
   picker lists all of it): its tenants (at least two, the least that shows tenant isolation, each with its own theme),
   its teams, and its people with their roles. `staffOrgSlug` in `src/app-config/abilities.ts` names the team of your
   operators: give them a team of their own, apart from the customers' teams, so a restricted person's limits can be
   seen in `pnpm dev`.
4. **Name your people in the tests**: edit the ids in `tests/people.ts` to people of your seed who fit each role it
   describes. `src/seed/people.test.ts` (`pnpm test:unit` runs it) then fails at a role your seed cannot fill and at any
   test that still names a person or tenant other than through `tests/people.ts`: fix what it names.
5. **Say what the product is**: `welcome.subtitle` in `messages/en.json` and `messages/es.json` (both, with the same
   keys; the product's name is already the app's).
6. **Make the gates green**: `pnpm verify` from the workspace root. A red you did not cause is worth checking against a
   run of the untouched workspace before you chase it.
