---
'@sssb/create': patch
'@sssb/tools': patch
---

### The generated app's tests name its seed people in one file

**Kind.** scaffold

**Action.** optional

**What changed.** Replacing the seed world broke eleven spec files and a unit test, each naming a person's id, name or
address or a tenant's slug or name, and nothing said what a test needed of its person. The tests now name them only
through `tests/people.ts`, by role: `teamAdmin`, `member` and `otherTenantAdmin`, each with a line on what the tests need
of it. `src/seed/people.test.ts` fails when a role there is one the seed cannot fill (a person, their role, their team in
their own tenant, not restricted; two tenants with different themes), and when another spec or test names a person or
tenant of the seed, or of the generated seed, but through `tests/people.ts` (a test id carrying one included).

**To adopt.** If your app kept the starter's specs, add `tests/people.ts` and `src/seed/people.test.ts` from the
generated app, name your people in `roleSpecs`, and replace each literal id, name, address and tenant in your specs and
unit tests with the `seedPeople` entry of the role it needs. Run `pnpm test:unit`: the check names each file that still names
a person or tenant of your seed or of the generated one.

**Now deletable.** A hand-kept list of the specs to edit when the seed changes, and per-spec constants repeating a seed
person's id.
