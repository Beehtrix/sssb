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
   (`src/app/[locale]/(protected)/dashboard/dashboard-glue.tsx`). Commit before you take it out: it then stays in your
   history, as it stays in SSSB's repository at the commit your workspace pins, and the command's own messages assume
   you can `git restore`.
2. **Take Items out** (its migrations, its entry in the personal-data inventory `src/app-config/personal-data.ts`, and
   the rest) from the app's directory: `pnpm exec sssb remove-items --drop-migrations --dry-run`, read what it
   will change, then `pnpm exec sssb remove-items --drop-migrations`, and delete the local data (`.data`) it names. The static demo's composition root (`src/demo-static/app.tsx`) loses
   Items with the rest.
   `--drop-migrations` is right only for a database that never ran Items' migrations, which is true of a workspace just
   generated; without it the migrations and the table stay, registered.
3. **Replace the seed world** in `src/seed/index.ts` with the product's own, rather than adding to it (every sign-in
   picker lists all of it): its tenants (at least two, the least that shows tenant isolation, each with its own theme),
   its teams, and its people with their roles. Keep every team's slug unique across all tenants: SSSB names a team by its
   slug alone in places. `staffOrgSlug` in `src/app-config/abilities.ts` must name one of your new teams, your
   operators': give them a team of their own, apart from the customers', since every member of it with standing may
   manage everything in its tenant, past every per-subject rule (a customer there would be an operator, and no rule's
   denial could be seen from that team). Its powers stop at that tenant. Where every tenant is a customer's, which
   tenant your operators sit in is a product decision: ask its owner before you pick (the guide's `teams-and-audit`
   topic).
4. **Name your people in the tests**: edit the ids in `tests/people.ts` to people of your seed who fit each role it
   describes. `src/seed/people.test.ts` (`pnpm test:unit` runs it) then fails at a role your seed cannot fill and at any
   test that still names a person or tenant other than through `tests/people.ts`: fix what it names.
5. **Say what the product is**: `welcome.subtitle` in every locale's catalog (`messages/<locale>.json`, with the same
   keys in each), and check `welcome.appName` and `welcome.title`, which the generator set from its `--name` (or the
   slug, title-cased).
6. **Make the gates green**: `pnpm verify` from the workspace root. A red you did not cause is worth checking against a
   run of the untouched workspace before you chase it.
