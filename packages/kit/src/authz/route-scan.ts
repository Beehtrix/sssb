import { type Dirent, existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { parentDomainProblem } from '../server-lib/cross-site'

/**
 * The analyser behind the authorization scan (each app's, ./app-exemptions.ts `scanApp`, and the kit's own over its
 * fixture, `authorized-mutations.test.ts`), split out so the scan's POLICY (which roots, which exemptions:
 * ./route-policy.ts and an app's own) is input rather than something this module knows. It reads route
 * files with the TypeScript compiler's parser and binder, never a regex over their text, and judges EACH
 * exported handler on its own, whatever its verb: a string, a comment, a call in another handler or a call in
 * statically dead code proves nothing about the handler in front of it. A read handler (GET, HEAD, OPTIONS) is held
 * to the same rule as a mutation, because a read of org-scoped data authorizes the read, and may pass in one more way:
 * by reading nothing (`readsNothing`): naming nothing from outside itself but inert globals, primitive consts, a few
 * named imports and its request, as a liveness probe, or a preflight whose headers are written inline, does.
 * Which reads touch org-scoped data is not guessed from what a handler calls, since a helper in another module that
 * resolves the org would hide it: a read that names anything else authorizes, or names an exemption whose gate it
 * passes, as a mutation does (safeinsights/sssb#103). Server Actions (`scanServerActions`) are
 * judged by the same rules as a POST, each export of a `'use server'` file and each function whose body opens with
 * `'use server'`; no exemption applies to one. The walks follow a symbolic link to a directory, as Next does.
 *
 * PAGES (`scanPages`, safeinsights/sssb#221). What Next renders on the server for a request outside a route handler is
 * judged as a READ: every `page`, `layout`, `template`, `default`, `loading`, `not-found`, `global-not-found`,
 * `forbidden` and `unauthorized` file, and every metadata route (`sitemap`, `robots`, `manifest`, `opengraph-image`,
 * `twitter-image`, `icon`, `apple-icon`), with the route extensions. Its `default` export and its `generateMetadata`,
 * `generateImageMetadata`, `generateSitemaps` and `generateViewport` exports (PAGE_EXPORTS) are each a handler, labelled
 * by export name, and pass as a read does: by reaching `authorize`, by reading nothing, or by an app's `reads-only`
 * exemption whose gate holds (no other gate kind applies to a page, and none at all to a page under an intercepting
 * segment). What a page may name and still read nothing is wider than for a route, and only for a page: the page
 * allow-list (PAGE_IMPORTS, PAGE_MEMBERS: the session, the catalog, the locale, a UI ability check), a component it only
 * renders as a JSX tag from a client module or a package (out of sight, as an imported helper is), a component of its
 * own file it only renders (read, as part of the page), a client module or package it loads with `import()` only to
 * render what it exports, and an imported Server Action it only hands on as a JSX attribute's value, which is judged on
 * its own (`outsideNamesOf`). A component file whose prologue is `'use client'` is not judged: it runs in
 * the browser, and reaches data only through routes, which are. A metadata route always is.
 *
 * WHAT "REACHES" MEANS. A call counts for a handler when it sits on that handler's own path:
 *
 * - in the handler's body, before any statement control cannot get past: `return`, `throw`, `break`,
 *   `continue`; an `if`, `try`, `switch` or labeled block every way through which does; a `while (true)` or
 *   `for (;;)` nothing breaks out of; a `do` whose body never falls through;
 * - not in a branch a constant condition rules out: `if (false)`, `false && …`, `true ? … : here`,
 *   `'x' ?? …`, an optional call on a receiver a constant makes nullish (`hook?.(…)` with `const hook = null`), or a
 *   `const` bound to such a literal. Constants are literals, `!`, `void` and parentheses;
 *   nothing else is evaluated;
 * - in a function literal passed as an argument (`withPortErrors(request, async () => { … })`), which the call is
 *   ASSUMED to invoke and to carry its failure in the call's own result. That is the wrapper idiom every route
 *   uses, and the one trust this module extends: it cannot read an imported wrapper to see whether it really
 *   calls its argument. It extends none to a callee whose code is in this file (`isSameFile`): a function is not
 *   followed through a parameter, so what such a callee is handed counts for nothing. Nor to a callee known never to
 *   hand a function's failure back (`neverCarriesFailure`): a timer or microtask (`setTimeout`, `setInterval`,
 *   `setImmediate`, `queueMicrotask`, `process.nextTick`; bare, as a member of `globalThis`, `self` or `window`, or
 *   imported from Node's `timers`), Next's `after` (and `unstable_after`), which runs its callback after the response,
 *   `Promise.resolve`, which never calls a function, a `.catch`, `.finally` or listener method (`.on`, `.once`,
 *   `addEventListener`, …) on any receiver, and the second argument of `.then`, which runs only on a rejection. A function
 *   handed to a callee whose result is RETURNED counts only where a throw at the call would also reach the outcome
 *   (not inside a `try` whose `catch` swallows): the callee may run it synchronously, a tracing span does;
 * - in a function declared in the SAME module and called (or passed as an argument) from the handler's
 *   path, followed to any depth. A function that is only defined, or that the file reassigns or declares twice,
 *   is not followed;
 * - where its denial reaches the handler's OUTCOME, the promise Next awaits. `authorize` throws synchronously, so a
 *   denial goes up through every synchronous frame, and is lost in three places:
 *   - an async boundary nobody awaits. In an `async` function a throw only rejects the function's promise, and a
 *     function handed to a call may run later (`.then`, a timer, an async wrapper). So a call into an `async`
 *     function, or one a function is handed to, carries the denial only when its result is `await`ed or returned
 *     on the spot (`settledBy`: `return`, an arrow's expression body; through parentheses, a type assertion, a
 *     ternary arm, the right of `&&`, `||`, `??` or a comma, or the left of `||` or `??`). A statement of its own,
 *     `void`, a variable awaited later, a `.then` or `.catch` chain, an argument, all leave the promise floating;
 *   - an array iteration method (`forEach`, `map`, …, by name on any receiver but an object whose code is in this
 *     file, and `Array.from`'s mapper). It drops an `async` function's promise, awaited or not, and runs a sync one
 *     in place, so its throw goes up through the call; but a `map`, `filter` or `flatMap` on a receiver that is
 *     visibly an iterator (`xs.values()`, `Iterator.from(…)`) runs nothing until consumed, and on a receiver whose
 *     head is an import (`R.forEach`, `parse(req).ids.map`), where the name may be a library's, a sync callback
 *     counts only when the call's result is settled, as for any imported callee. The one way an async callback's
 *     failure comes back is `Promise.all(xs.map(async …))` awaited or returned: Promise.all rejects with the first
 *     rejection. `allSettled` never rejects, and `any` and `race` settle on another promise, so they do not count.
 *     (`Array.fromAsync` awaits what its mapper returns, so it is trusted like any imported callee);
 *   - a `try` whose `catch` can do anything but rethrow (fall through, `return`, `break` or `continue` out of
 *     itself), or whose `finally` can leave in the throw's place. A promise the `try` returns (`return p`) is not
 *     caught; `return await p` throws inside it.
 *   (The rule is syntactic: a sync function counts as throwing in place, and an `authorize` named by
 *   `ScanOptions.authorizeModules` must throw synchronously too, as SSSB's does.)
 *
 * For a handler that is a wrapper's result (`export const POST = withX(fn)`), the wrapper call itself and
 * its other arguments run once, when the module loads; only the functions handed to it run per request, so
 * only those are the handler's path. The wrapper, being what Next calls, is trusted to carry their failure, unless
 * its code is in this file, or it sits inside a wrapper whose code is.
 *
 * What is NOT followed, and so does not count: a call into another module (an imported helper that calls
 * `authorize` inside it), a method on an object, a getter, a class body, a generator (calling one runs none of its
 * body), and a parameter or destructuring default (it runs only when the value is missing). Each of those fails the
 * handler.
 *
 * WHAT COUNTS AS `authorize`: a call to the `authorize` imported from one of `ScanOptions.authorizeModules`
 * (SSSB's `@sssb/kit/authz/authorize` by default), under any local name or through a namespace import, by a
 * value import (not `import type`, not a JSDoc `@import`). A local function that happens to be named
 * `authorize` is followed like any other, so it counts only if it calls the real one.
 *
 * A MODULE IS ITS FILE, NEVER ITS SPELLING (safeinsights/sssb#478; `RootScanner.sameModule`). An import counts as one
 * of those modules (or as SSSB's `auth`, ADAPTERS_MODULE, or `requirePersonCaller`, PERSON_CALLER) only when it lands,
 * by real path, on the file the module resolves to from the app's directory through its installed packages
 * (`pinnedResolve`: TypeScript's resolver with fixed options, so neither a tsconfig's `paths` nor the process running
 * the scan, Vitest or a loader such as `tsx`, can move it), and could load no other file. How the import lands:
 *
 * - a RELATIVE specifier (`../authz/authorize`, as the kit's own source writes it) by its own path alone
 *   (`lexicalFile`): the file, or the path with a source extension or an `index` added, exactly one of which exists,
 *   and never a directory with a `package.json` of its own (whose `main` a bundler loads in place of its `index`);
 * - a BARE specifier only when it names the module's own package (`@sssb/kit/…`), resolved with the app's own
 *   resolution, its tsconfig's `paths` included, as its build reads them (`importedFile`): never through another
 *   package's `package.json`, never with another file beside the one TypeScript reads (`moduleCandidates`), never
 *   through a `paths` entry with more than one substitution that loads something (a bundler may take one TypeScript
 *   skipped: `loadablePathsSubstitutions`), and, from a `node_modules`, only where no nearer copy of the package could
 *   answer it (`installedFrom`).
 *
 * So an app whose `paths` send `@sssb/kit/authz/authorize` (or `@sssb/kit/*`) to a file of its own gets no `authorize`
 * at all, and the conformance suite says why in one line (`kitResolutionProblem`); SSSB's apps, whose `paths` send
 * `@sssb/kit/*` to the kit's source, land on the same file as the workspace link. A route that re-exports a handler
 * SSSB's kit declares (safeinsights/sssb#472,
 * `export { askForOwnCopyPOST as POST } from '@sssb/kit/server-lib/personal-data-handlers'`) has the kit's own body
 * judged by every rule here, as a route's is, its relative imports counted by the same rule. A barrel that re-exports
 * `authorize` resolves to the barrel, not to the module, so it does not count. Nothing counts where the module does
 * not resolve from the app's real directory, or resolves to the app's own code (`isAppsOwn`: in a package whose
 * directory holds the app, as for an app whose own `package.json` is named `@sssb/kit` or whose
 * `node_modules/@sssb/kit` links back into it, or anywhere in the app outside its `node_modules`), unless the root says
 * it is SSSB's own fixture (`ScanRoot.insideKit`). A workspace package with a second copy of the kit of its own is not
 * the app's kit either, so a handler there that imports it counts nothing. What this does not catch, which only a
 * route written to fool the scan does (outside ADR-0012's threat model): a `paths` entry that sends the kit's own
 * spelling to a directory whose `package.json` names the kit's file as its `types`, and an alias the scan never reads
 * (a bundler's own `resolve.alias`, a `next.config` that names another tsconfig).
 *
 * WHOSE ACTOR (safeinsights/sssb#364). An `authorize` call counts only when its actor, the first argument, is the
 * caller the handler resolved for THIS request (`Reach.actorRefusal`), traced through the handler's own locals (every
 * value one is bound to: its initializer, a destructuring default, and each `=`, `??=`, `||=` or `&&=` to a `let`,
 * through parentheses and type assertions; an awaited `Promise.all([…])` destructured by position gives each name its
 * own element), property reads (`ctx.actor`), an element read whose key brings in nothing of the request, `await`,
 * either arm of a ternary and either side of `&&`, `||` or `??`. It counts when it comes from:
 *
 * - the session: `auth.requireUser()` or `auth.getCurrentUser()`, a member of that name called on an import or on an
 *   ambient `declare` the file never assigns (`isSessionReceiver`), and handed nothing of the request. A call that
 *   names `pendingSecondFactor`, or reads SSSB's `auth` by a key not written out, never counts: the first answers a
 *   person whose session lacks a required second factor (an imported helper that returns what it answers is not seen);
 * - `abilityActorFromUser` or `abilityActorFromService`, imported by that name, whose first argument is itself such an
 *   actor (`abilityActorFromService(identity)`, `identity` the service wrapper's). SSSB's other builders
 *   (`abilityActorFromCredential`, `machineActor`) are judged as a helper is, by what they are handed;
 * - SSSB's `requirePersonCaller` (`@sssb/kit/server-lib/person-caller`, imported from that module), in a route: it
 *   verifies the token in the request it is handed, or reads the session, so the request it is handed is not judged; its
 *   verifier must be a name imported from another module or a namespace import's member, and it is called directly
 *   (not through `.call`, `.apply` or `.bind`) with no spread argument (`personCallerRefusal`);
 * - the `actor` or `identity` of the function SSSB's `withServiceCaller` is handed in a route (`SERVICE_CALLER`, by the
 *   file its import resolves to, never a wrapper of the app's own under that name: safeinsights/sssb#942), destructured as a plain field
 *   (`withServiceCaller(async ({ actor }) => …)`) or read off a whole parameter (`ctx.actor`), neither reassigned, in a
 *   function nothing else can call (`onlyServiceHanded`: written in place, or named, not exported, and named only as
 *   the first argument of SSSB's `withServiceCaller`, in a file with no direct `eval`):
 *   the wrapper builds them from the key it verified, and is trusted as the gate `service/` requires is. Its `request`
 *   and `params`, and any other wrapper's parameters, are refused: a wrapper may hand on the request;
 * - a helper imported from another module (`const user = await currentUser()`, `machineActor({ … })`), handed
 *   nothing of the request (`clientInput`): no parameter (of the handler, the action or a callback), `this`,
 *   `arguments`, value captured from an enclosing function, `next/headers` (its `headers()` or `cookies()`, a namespace
 *   import of it, or it loaded by `import()` or `require()`), or module-level name the file assigns, directly or
 *   through a local, a module-level value or a function or class of the file that reads one. Its code is out of
 *   sight, as every imported helper's is: it is trusted to resolve the caller as `auth.requireUser()` does, and a
 *   helper that returns whatever it finds is not seen;
 * - a function of this file it calls, every `return` of which is such an actor, with each parameter bound to what the
 *   call hands it; a parameter of a function of this file is likewise the actor its call hands it, unless the
 *   function reassigns it, and nothing when the function is handed on rather than called (`xs.forEach(check)`);
 * - a module-level value (a `const`, an import, an ambient `declare`): bound once, when the module loads, never from a
 *   request, and never another request's. A module-level `let` or `var` the file assigns is refused, since it can hold
 *   another request's caller.
 *
 * It does NOT count when it is a parameter of the handler (Next fills it from the request), of a page (from the URL),
 * or of a Server Action, inline or exported, directly or through a wrapper (the client sends it); a parameter the
 * function reassigns; a name captured from an enclosing function the walk did not run, such as the `user` a page
 * resolved while rendering, which an inline `'use server'` function closing over it replays on every call (Next
 * encrypts it into the page); a parameter of any other callback (an element of a list, a promise's value); anything
 * read from the request (`await request.json()`) or built in place (an object literal); a local written in a way the
 * scan does not follow (`++`, a compound assignment, a destructuring target) or declared twice; or an actor whose
 * trace runs past ACTOR_DEPTH or ACTOR_STEPS (a function is also walked under at most MAX_WALKS bindings), which is
 * refused as anything out of the scan's sight is. A refused call is named in the failure (`HandlerFacts.actorRefusals`).
 * Like the rest of the scan this is a check of the KIND of actor, not a proof: a helper's result, `withServiceCaller`'s
 * `actor` and a module-level value are taken on trust, and a write through a property (`Object.assign(user, body)`,
 * `session.user = body.user`) is not seen.
 *
 * WHOSE ORG (safeinsights/sssb#377). A person from a session is judged with the role they hold in their session's
 * active org, so the session form `authorize(user, activeOrgId, action, subject)` (four arguments) and
 * `abilityActorFromUser(user, activeOrgId)` count only when `activeOrgId` brings in nothing of the request
 * (`orgRefusal`, by `clientInput`, which here reads a call to a function of this file by what the call hands it). So
 * `user.orgSlug`, an id the kit's lookups resolve from it, a literal, or the field of a scope an imported helper (or a
 * function of this file) resolves from the session's user count, and `body.orgId`, a query string's org, and the id
 * looked up for a slug the body names do not. A callback in the org's data flow (`orgs.find((o) => …)`) is read with
 * its parameters bound to nothing of the request, since the call it is handed is read where it stands. The org is
 * judged before a spread that follows it (`authorize(user, org, ...rest)`), and a spread in its place is refused; one
 * that hides it among a wrapper's arguments (`authorize(user, ...rest)`) is out of sight. The
 * kit itself refuses any org but the session's for a person with standing when it runs (`isSessionOrg`,
 * ../db/session-org.ts, from `abilityActorFromUser`), which is the
 * enforcement: this check names a request-derived org where it is written, and does not prove that an org the request
 * did not supply is the session's (a module-level value, an imported helper's result taken on trust, or a spread an
 * app's own wrapper of `authorize` hands on is not judged for its org).
 *
 * WHAT COUNTS AS A GATE'S NAME: the same rule, by binding (`gateName`). A gate's call counts wherever it RUNS on the
 * handler's path, whatever a `try` around it does with its failure (a `calls` gate says what the route's mutation is,
 * so what matters is that it runs). One in a function that never runs, or runs only later and not for the handler (a
 * same-file callee the scan does not follow, a lazy iterator, a timer, a listener, a `.catch` handler, an `after`
 * callback), does not count. `withWebhookSecret`, `isSimulated` and an app's own `calls` callee (`partner.ping`)
 * count only when the name (the head of a dotted one) is a value import kept under the name it is exported by, from
 * any module; a namespace member reads under its own name. A local look-alike (`const isSimulated = true`) or an alias
 * (`import { identity as withWebhookSecret }`) is not the gate. A framework `calls` gate's callee (`auth.updateProfile`,
 * `redeemCliLoginCode`) is pinned instead, as `authorize` is, to the kit's file and the name it exports there
 * (`KitCallee`, safeinsights/sssb#1001): a function of the app's own under that name, imported from any other module,
 * is not it.
 *
 * A handler the module cannot resolve at all (a destructured export, a `let`, a reassigned function, an
 * unresolvable re-export, a file that does not parse, a module that is not an ES module) is REFUSED with
 * the reason, and a refusal is a failure.
 *
 * WHAT IT DOES NOT PROVE. "Reaches" is MAY-reach: some path through the handler passes an `authorize` whose denial
 * stops it. It does not prove that EVERY path does, nor that the call comes before the mutation. A handler that
 * returns early on an attacker's input before authorizing, authorizes only inside an `if`, mutates first and
 * authorizes after, or authorizes in a loop over a list that may be empty, passes. Only a branch a constant rules
 * out is dead to it; a condition it cannot evaluate is taken both ways. The rule an author keeps by hand is
 * stronger: authorize before anything else the handler does, on every path.
 */

/** The verbs that mutate. */
const MUTATING_VERBS: readonly string[] = ['POST', 'PUT', 'PATCH', 'DELETE']

/**
 * The verbs that read. A read handler is judged as a mutation is, with one more way to pass: it reads nothing
 * (`HandlerFacts.readsNothing`), as a liveness probe, or a CORS preflight whose headers are written inline, does. A read of org-scoped data
 * authorizes the read, since the session's org says where a person is placed, not that they may read there.
 */
const READ_VERBS: readonly string[] = ['GET', 'HEAD', 'OPTIONS']

/** Every verb Next routes to an exported handler: each one the module exports is judged. */
const JUDGED_VERBS: readonly string[] = [...MUTATING_VERBS, ...READ_VERBS]

/**
 * The exports of a page, layout or metadata route that Next calls on the server per request, each judged as a READ
 * handler labelled by its name: the component (`default`), and the functions that compute its metadata or its
 * metadata routes' list, and `generateViewport`. `generateStaticParams` runs at build time, and `metadata`, `viewport`
 * and the route segment options are values, so none of them is a handler.
 */
const PAGE_EXPORTS: readonly string[] = [
    'default',
    'generateMetadata',
    'generateImageMetadata',
    'generateSitemaps',
    'generateViewport',
]

/** Whether `verb` reads (GET, HEAD, OPTIONS, or a page's export: PAGE_EXPORTS) rather than mutates. */
export function isReadVerb(verb: string): boolean {
    return READ_VERBS.includes(verb) || PAGE_EXPORTS.includes(verb)
}

// Next.js routes route.ts/tsx/js/jsx/mjs. All of them, or the scan is bypassable by filename.
const ROUTE_FILE = /^route\.(?:mjs|[jt]sx?)$/

/**
 * The files Next renders on the server for a page's URL, with the route extensions: the page and what wraps or stands
 * in for it (`layout`, `template`, `default`, `loading`, `not-found`, `global-not-found`, `forbidden`,
 * `unauthorized`), and the metadata routes Next serves at their own URL without a `route.ts` (METADATA_FILE; an image one
 * may carry a one-digit suffix, `icon1.tsx`, as Next's own matcher allows). `error` and `global-error` are not here:
 * Next requires both to be client components.
 */
const PAGE_FILE =
    /^(?:page|layout|template|default|loading|not-found|global-not-found|forbidden|unauthorized|sitemap|robots|manifest|(?:opengraph-image|twitter-image|icon|apple-icon)\d?)\.(?:mjs|[jt]sx?)$/

/** The metadata routes among PAGE_FILE: they run on the server whatever their prologue says, so none is skipped as a client file. */
const METADATA_FILE = /^(?:sitemap|robots|manifest|(?:opengraph-image|twitter-image|icon|apple-icon)\d?)\./

/** A file named for a page, layout or metadata route with one extension of code the scan does not read (`unreadPageFiles`). */
const UNREAD_PAGE_FILE =
    /^(?:page|layout|template|default|loading|not-found|global-not-found|forbidden|unauthorized|sitemap|robots|manifest|(?:opengraph-image|twitter-image|icon|apple-icon)\d?)\.(?:mts|cts|cjs|mdx|md)$/

/**
 * Whether Next routes what is under a directory: not a private folder, `_name` (Next's own convention: a folder whose
 * name starts with `_` and everything in it is left out of routing; `%5Fname` is how a URL segment starting with `_` is
 * written). The route, page and unread-file walks skip one; the Server Action walk does not, since an action is served
 * wherever it is declared.
 */
function isRoutedDirectory(name: string): boolean {
    return !name.startsWith('_')
}

/** Whether `name` (a file's base name) is one of the files `scanPages` judges. */
export function isPageFileName(name: string): boolean {
    return PAGE_FILE.test(name)
}

/** The extensions one extensionless module specifier can land on, in TypeScript's resolution or the bundler's. */
const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']

/**
 * Every file the module TypeScript resolved to could have been, by the bundler's rules: `impl` with any source
 * extension, `impl/index` with any, and `impl/package.json` (whose `main` the bundler may follow). For a resolved
 * `impl/index.ts`, the module is `impl`.
 */
function moduleCandidates(resolvedFile: string): string[] {
    const stem = resolvedFile.replace(/\.[cm]?[jt]sx?$/, '')
    const base = path.basename(stem) === 'index' ? path.dirname(stem) : stem
    return [
        ...SOURCE_EXTENSIONS.map((ext) => base + ext),
        ...SOURCE_EXTENSIONS.map((ext) => path.join(base, `index${ext}`)),
        path.join(base, 'package.json'),
    ].filter((file) => existsSync(file))
}

export interface ScanRoot {
    /** Human label: disambiguates identical route paths across roots. */
    label: string
    /** Where the walk starts. */
    dir: string
    /**
     * Where exemption paths are measured from. A file outside it gets a `../` path, which only an app's `outsideApi`
     * entry (a `reads-only` one, for reads) can match.
     */
    exemptDir: string
    /**
     * The tsconfig whose module resolution (its `paths`, its `moduleResolution`) re-exports and imported
     * handlers are followed with. Without one, relative specifiers and packages resolve, aliases do not.
     */
    tsconfig?: string | undefined
    /**
     * The app's own directory: where `@sssb/kit` is resolved from (its real package directory is out of a page's sight,
     * unless the app sits inside it), where a tsconfig's `paths` are measured from without a `baseUrl` or tsconfig, and
     * what an installed package's `node_modules` must sit at or above (`isInstalled`). Default: `dir`.
     */
    appDir?: string | undefined
    /**
     * The app is SSSB's own fixture, inside the kit's package directory, so the kit's modules may resolve into the
     * package that holds it (`RootScanner.sameModule`). Never set for an app: one inside the package its `authorize`
     * resolves to could make its own file the kit.
     */
    insideKit?: true
}

/**
 * What an exemption's gate requires of ONE handler. Each kind is checked per verb, and every name in it
 * must be a value import in the route's module (see the header):
 *
 * - `wrapped-by`: the handler IS a call to one of `callees` (`export const POST = withWebhookSecret(…)`).
 *   For a guard that wraps the handler, reaching it is not enough: the guard has to be what Next calls.
 * - `calls`: the handler reaches a call to one of `callees`: a dotted name (`partner.ping`), matched by name
 *   (`gateName`), as an app's own entry names its own call; or a `KitCallee`, the kit's function pinned to the kit file
 *   its import lands on and the name that file exports it under (safeinsights/sssb#1001), which is how every framework
 *   `calls` gate names its callee, so a look-alike of the app's own with the right name is not the gate.
 * - `opens-with-simulated-404`: the handler's FIRST statement (after a directive prologue) is `if (!isSimulated)`
 *   and its branch does nothing but return or throw a response built from literals (`return new Response(null,
 *   { status: 404 })`, `return Response.json(…)`, `throw new NotFoundError(…)` with the error imported from
 *   `@sssb/kit/ports/errors`, or a global `…Error`), no parameter runs code before it (a default), and the file
 *   assigns to none of the globals that branch builds (`Response`, `JSON`, an `…Error`), so the real-mode path
 *   does nothing.
 * - `reads-only`: a READ handler (GET, HEAD, OPTIONS) that reads nothing (`readsNothing`) but the `names` listed, a
 *   map of each named import's exported name to the module it must come from (`{ corsHeaders: 'src/lib/cors.ts' }`):
 *   the PIN (`ImportSource.pins` says what one matches), so a same-named export of another module is not covered by a
 *   reason written for the pinned one (safeinsights/sssb#220, the authorization review's Z2). No
 *   value of the route's own file can be listed, since code of the file can change it. Every other name it refers to from outside itself is an
 *   inert value, and it names no global off the inert list (`fetch`, `process`). It never holds for a mutation, and an
 *   entry whose gate it is applies to reads only, so a mutation at its path is judged by the exemption it would have
 *   had without the entry. It is the one gate an app may put outside `src/app/api` or under one of the framework's
 *   exempt prefixes (./app-exemptions.ts). What it proves: the read touches nothing but its request, inert values and
 *   those names, so the entry's reason has to cover exactly those names (safeinsights/sssb#220).
 */
export type Gate =
    | { kind: 'wrapped-by'; callees: readonly string[] }
    | { kind: 'calls'; callees: readonly (string | KitCallee)[] }
    | { kind: 'opens-with-simulated-404' }
    | { kind: 'reads-only'; names: Readonly<Record<string, string>> }

/**
 * A `calls` gate's callee pinned to the kit (safeinsights/sssb#1001, #1013), as `authorize` and `withServiceCaller` are
 * (the header, "A MODULE IS ITS FILE"): a call counts only when its head is a value import that lands, by real path, on
 * `kitFile` of the `@sssb/kit` the app resolves (`RootScanner.kitCallKey`), and the import names `name`, the export of
 * that file, under any local name (a namespace import of the file, `adapters.auth`, names its member). `member`, when
 * given, is the one member called on it (`auth.updateProfile` is `{ name: 'auth', member: 'updateProfile' }`).
 *
 * `kitFile` is the module's source file, relative to the kit's package directory (`src/adapters/index.ts`), not a
 * published subpath, so a function of a module the kit does not publish (`src/server-lib/cli-login.ts`) can be pinned:
 * no import of that module an app writes counts (a bare one does not resolve through the `exports` map, and a relative
 * one counts only from the kit's own files), so the only route that reaches its function is the kit's own handler,
 * re-exported, whose body imports it relatively. A framework pin only: an app's own entry names its callees by name.
 */
export interface KitCallee {
    kitFile: string
    name: string
    member?: string
    /**
     * How an app's route reaches it, as a failure says it (an import of a published subpath, or the kit's handler to
     * re-export), since `kitFile` is a path an app never writes.
     */
    reach?: string
}

/** The key a pinned callee is recorded under in `HandlerFacts.kitCalls`: `src/adapters/index.ts#auth.updateProfile`. */
function kitCalleeKey(callee: KitCallee): string {
    return `${callee.kitFile}#${callee.member === undefined ? callee.name : `${callee.name}.${callee.member}`}`
}

/** A pinned callee as a failure names it. */
function describeKitCallee(callee: KitCallee): string {
    const called = callee.member === undefined ? callee.name : `${callee.name}.${callee.member}`
    return `${called}(…) from SSSB's ${callee.kitFile}${callee.reach === undefined ? '' : ` (${callee.reach})`}`
}

/**
 * Where one name a handler reads comes from (`HandlerFacts.outsideSources`): the import's specifier, whether it
 * resolves, and the pins a `reads-only` gate may give the name and hold for this import (`RootScanner.pinsOf`):
 *
 * - the specifier itself (a package's `next/headers`, `@sssb/kit/adapters/fake/auth`, or an alias's `@/seed`), when it
 *   resolves, and from the app's directory to the file it resolves to here (so a `node_modules` nearer the importing
 *   file cannot swap the module under the pin, and an uninstalled package answers to nothing), and it is not the path
 *   of a file in the app (that string is a path pin only, below, so a tsconfig `paths` entry spelled like one cannot
 *   answer to it). A relative or absolute specifier may land here too, but no pin can be written to match it: a pin
 *   has no `.`, `..` or empty segment (`isPin` in ./route-policy.ts);
 * - the app-relative path, `/`-separated and with its extension, of the file the import resolves to, and of the file
 *   that declares the export (followed through re-exports) when it declares it under the name imported (a barrel's
 *   `export { rows as corsHeaders }` leaves `corsHeaders` the barrel's): `src/seed/index.ts`, `src/lib/cors.ts`. Only a
 *   file inside the app's directory and not through a `node_modules` has one.
 */
export interface ImportSource {
    specifier: string
    /** The specifier resolves from the importing file. */
    resolves: boolean
    pins: readonly string[]
}

/** What the analyser found on one handler's path. */
export interface HandlerFacts {
    /**
     * A call to `authorize` imported from one of the scan's authorize modules is on the handler's path, with an actor
     * the handler resolved for its request (the header's "WHOSE ACTOR").
     */
    reachesAuthorize: boolean
    /**
     * Each `authorize` call on the handler's path that did not count for its actor, with why, so a failure can say so.
     * Absent or empty when there is none.
     */
    actorRefusals?: readonly string[]
    /** Gate name (`gateName`) of the call the handler IS (`export const POST = withX(…)` → `withX`), or null. */
    wrappedBy: string | null
    /** Gate name (`gateName`) of every call on the handler's path that has one (`auth.updateProfile`). */
    calls: ReadonlySet<string>
    /**
     * The kit's function every call on the handler's path reaches through an import that lands on a file of the kit
     * (`RootScanner.kitCallKey`), keyed as `kitCalleeKey` writes a pinned callee (`src/adapters/index.ts#auth.updateProfile`).
     * What a `KitCallee` in a `calls` gate is matched against. Absent is empty.
     */
    kitCalls?: ReadonlySet<string>
    /** The handler opens with the inert `if (!isSimulated)` gate and no parameter runs code (`opensWithSimulated404`). */
    opensWithSimulated404: boolean
    /**
     * The handler opens with the cross-site guard (`ScanOptions.crossSiteGuard`, `RootScanner.opensWithGuard`): its
     * first statement, after an opening simulated-mode 404 with no `else`, is the guard's idiom on its own first
     * parameter (`const refused = refuseCrossSite(request)` then `if (refused) return refused`), or
     * `return withPortErrors(request, …)` on that parameter, whose other arguments are function literals or names,
     * where that imported wrapper opens with the idiom on its own first parameter. A handler that opens with the
     * simulated-mode 404 may instead follow it with the same idiom on the form-accepting guard
     * (`refuseCrossSiteAcceptingForms`, `CrossSiteGuardNames.simulatedFormGuard`), with no second argument or its one
     * option written as a literal (`isSiblingsOption`), and no other handler may. No
     * parameter of the handler or the wrapper may run code (a default). Names are matched, not modules (`gateName`).
     */
    reachesCrossSiteGuard: boolean
    /**
     * Names from outside the handler that it refers to and that are not inert (`outsideNamesOf`), or null when it
     * does something no name can excuse. Empty exactly when `readsNothing` holds. What a `reads-only` gate reads.
     */
    outsideNames: ReadonlySet<string> | null
    /** Why `outsideNames` is null (the first thing no name can excuse), or null when it is not. */
    outsideRefusal: string | null
    /** Where each of `outsideNames` is imported from (one source per import that names it), or null with them. */
    outsideSources: ReadonlyMap<string, readonly ImportSource[]> | null
    /**
     * The handler is a function (not a wrapper's result) whose code, read lexically, names nothing from outside it
     * but inert globals, a few named imports and literal constants (`readsNothing`), so the only data in its reach is
     * its request. What lets a read handler pass without `authorize`.
     */
    readsNothing: boolean
}

/** One exported handler: its facts, or why it could not be read (a refusal is a failure). */
export type Handler =
    { verb: string; facts: HandlerFacts; refusal?: never } | { verb: string; refusal: string; facts?: never }

export interface ScannedRoute {
    root: string
    /** Path relative to the root's `exemptDir`, `/`-separated, with route groups' and slots' segments dropped (`exemptRel`). */
    rel: string
    /** The path as written, relative to `exemptDir`, when it differs from `rel` (a route group or slot in it). */
    written?: string
    file: string
    /**
     * One entry per exported verb Next routes (`JUDGED_VERBS`), or for a page, per export Next calls (`PAGE_EXPORTS`).
     * Empty for a file that exports none, and for a `'use client'` page.
     */
    handlers: Handler[]
    /** The file is a page, layout or metadata route (`scanPages`), whose handlers are reads judged by `judge`'s page rules. */
    page?: true
    /**
     * The page is under an intercepting segment (`(.)x`): judged like any page, but no exemption applies to it, since Next
     * also serves it at the URL it intercepts and a path-keyed entry cannot tell which.
     */
    intercepting?: true
}

export interface ScanOptions {
    /** Module specifiers whose `authorize` export is the choke point. Default: SSSB's. */
    authorizeModules?: readonly string[]
    /** The cross-site guard and the wrappers that may carry it (`HandlerFacts.reachesCrossSiteGuard`). Default: SSSB's. */
    crossSiteGuard?: CrossSiteGuardNames
}

/**
 * The names `HandlerFacts.reachesCrossSiteGuard` reads: the guard (`refuseCrossSite`, `@sssb/kit/server-lib/cross-site`)
 * and the wrappers that may carry it (`withPortErrors`, the app's own, in its `src/app/api/respond.ts`), which the scan
 * follows to their declaration through the imports; and the guard that also lets a form through
 * (`refuseCrossSiteAcceptingForms`), which counts only right after an opening simulated-mode 404.
 */
export interface CrossSiteGuardNames {
    guard: string
    wrappers: readonly string[]
    /** Absent: no handler may open with a form-accepting guard. */
    simulatedFormGuard?: string
}

const CROSS_SITE_GUARD: CrossSiteGuardNames = {
    guard: 'refuseCrossSite',
    wrappers: ['withPortErrors'],
    simulatedFormGuard: 'refuseCrossSiteAcceptingForms',
}

/** Every route file under every root, each with its exported handlers analysed. */
export function scanRoutes(roots: readonly ScanRoot[], options: ScanOptions = {}): ScannedRoute[] {
    return scanFiles(roots, options, false)
}

/**
 * Every page, layout and metadata route under every root (PAGE_FILE), each with its exports Next calls (PAGE_EXPORTS)
 * analysed as reads; a `'use client'` COMPONENT file has none (a metadata route is judged whatever its prologue).
 * Matched by URL as a route is (`exemptRel`). A page under an intercepting segment is judged, marked `intercepting` so
 * that no exemption applies to it, where a route there is refused outright (safeinsights/sssb#221).
 */
export function scanPages(roots: readonly ScanRoot[], options: ScanOptions = {}): ScannedRoute[] {
    return scanFiles(roots, options, true)
}

function scanFiles(roots: readonly ScanRoot[], options: ScanOptions, page: boolean): ScannedRoute[] {
    const authorizeModules = options.authorizeModules ?? ['@sssb/kit/authz/authorize']
    const crossSite = options.crossSiteGuard ?? CROSS_SITE_GUARD
    const what = page ? 'page' : 'route'
    return roots.flatMap((root) => {
        const scanner = new RootScanner(root, authorizeModules, crossSite)
        const unreadable = new Map<string, string>()
        const accept = page ? PAGE_FILE : ROUTE_FILE
        const files = walkFiles(
            root.dir,
            (name) => accept.test(name),
            isRoutedDirectory,
            new Set(),
            new Map(),
            unreadable,
        )
        const routes: ScannedRoute[] = files.map((file) => {
            const written = path.relative(root.exemptDir, file).split(path.sep).join('/')
            const rel = exemptRel(root, file)
            const intercepting = path
                .relative(root.dir, file)
                .split(path.sep)
                .some((s) => INTERCEPTING_SEGMENT.test(s))
            return {
                root: root.label,
                rel,
                ...(written === rel ? {} : { written }),
                file,
                handlers:
                    intercepting && !page
                        ? [
                              {
                                  verb: '*',
                                  refusal:
                                      `the ${what} is under an intercepting segment (\`(.)x\`, \`(..)x\`, \`(...)x\`), which ` +
                                      'Next also serves at the URL it intercepts, so the scan cannot tell which rules apply; ' +
                                      `serve it from a ${what} that is not intercepting`,
                              },
                          ]
                        : page
                          ? scanner.pageHandlers(file)
                          : scanner.handlers(file),
                ...(page ? { page: true as const } : {}),
                ...(page && intercepting ? { intercepting: true as const } : {}),
            }
        })
        for (const [dir, code] of unreadable) {
            routes.push({
                root: root.label,
                rel: exemptRel(root, dir),
                file: dir,
                handlers: [{ verb: '*', refusal: unreadableRefusal(code) }],
                ...(page ? { page: true as const } : {}),
            })
        }
        return routes
    })
}

/**
 * A route's path relative to the root's `exemptDir`, as Next serves it: a route group's `(name)` segment is not part of
 * the URL, so it is dropped before the path is matched against an exemption or a required gate. Without that,
 * `api/(internal)/service/x/route.ts`, served at `/api/service/x`, escaped the `service/` gate, and
 * `(app)/api/x/route.ts` read as a route outside `api/`. Measured from the directory above `exemptDir`, so a group
 * above it (`src/app/(app)/api/…`) is dropped too.
 */
export function exemptRel(root: Pick<ScanRoot, 'exemptDir'>, file: string): string {
    const base = path.basename(root.exemptDir)
    const segments = path
        .relative(path.dirname(root.exemptDir), file)
        .split(path.sep)
        .filter((segment) => !isUnroutedSegment(segment))
    return segments[0] === base ? segments.slice(1).join('/') : ['..', ...segments].join('/')
}

/**
 * A segment that is not part of the URL Next serves a route at: a route group `(name)` and a parallel route's slot
 * `@name` (Next's own `normalizeAppPath` drops both).
 */
export function isUnroutedSegment(segment: string): boolean {
    return /^\(.*\)$/.test(segment) || segment.startsWith('@')
}

/**
 * An intercepting route's segment, `(.)x`, `(..)x`, `(...)x` or `(..)(..)x`: Next serves what is under it at the URL it
 * intercepts too, on a header the client sends, so a path-keyed rule cannot tell which URL it answers.
 */
const INTERCEPTING_SEGMENT = /^(?:\(\.{1,3}\))+/

/** The refusal for a directory the walk could not read: a failure, since a route, a page or an action may be in it. */
function unreadableRefusal(code: string): string {
    return `the directory could not be read (${code}), so a route, page or Server Action in it would go unchecked`
}

/**
 * Files under `dir` named `route.<something>` that the scan does not read as a route (`route.mts`, `route.api.ts`):
 * Next serves `route.<ext>` for every extension its `pageExtensions` names, which the scan does not read, so such a
 * file may be a route nobody checked. A colocated test artefact (`route.test.ts`, `route.integration.test.ts`,
 * `route.spec.tsx`, `route.stories.tsx`, `route.bench.ts`, `route.test-d.ts`, a `.snap`) and a declaration file are
 * not routes.
 */
export function unreadRouteFiles(dir: string): string[] {
    const named = (name: string) =>
        /^route\./.test(name) &&
        !ROUTE_FILE.test(name) &&
        !/^route\.(?:[\w-]+\.)*(?:test|spec|stories|bench|test-d)\.[cm]?[jt]sx?$/.test(name) &&
        !/\.d\.[cm]?ts$/.test(name) &&
        !name.endsWith('.snap')
    return walkFiles(dir, named, isRoutedDirectory)
}

/**
 * Files under `dir` named for a page, layout or metadata route with one extension of code the scan does not read
 * (`.mts`, `.cts`, `.cjs`, `.mdx` or `.md`: `page.mts`, `layout.cjs`, `page.mdx`, `default.md`): Next serves it for a
 * `pageExtensions` entry, so it may be a page nobody checked. (An app whose `next.config` sets `pageExtensions` at all
 * fails the check itself: `scanApp`.) Only `<name>.<extension>`: a file with a middle segment (`page.css.ts`,
 * `layout.styles.ts`, `page.spec.e2e.ts`) is a module of its own, and an asset (`page.module.css`, a static `icon.png`,
 * `manifest.json`, `robots.txt`) is not code. A private folder (`_lib`) is not walked, as Next routes nothing in it.
 */
export function unreadPageFiles(dir: string): string[] {
    const named = (name: string) => UNREAD_PAGE_FILE.test(name)
    return walkFiles(dir, named, isRoutedDirectory)
}

/**
 * Every file under `dir` whose name `accept`s, descending into each directory `descend` allows. A symbolic link to
 * a directory is followed as Next's own walk follows it (a `Dirent` reports the link, not a directory, so a walk
 * that asked only `isDirectory()` skipped every route behind one), and a link back to a directory the walk is
 * already inside is not, so a cycle ends. A file's path is the one the walk reached it by, link included: that is
 * the path Next serves it at.
 */
function walkFiles(
    dir: string,
    accept: (name: string) => boolean,
    descend: (name: string) => boolean,
    ancestors: ReadonlySet<string> = new Set(),
    walked: Map<string, { base: string; files: string[] }> = new Map(),
    unreadable: Map<string, string> = new Map(),
): string[] {
    // A directory the walk cannot read (EACCES, or removed mid-walk: ENOENT) may hold a route: it is recorded in
    // `unreadable` with the error's code, for the caller to report as a failure, never skipped in silence.
    let real: string
    let listed: Dirent[]
    try {
        real = realpathSync(dir)
        if (ancestors.has(real)) return []
        listed = readdirSync(dir, { withFileTypes: true })
    } catch (error) {
        unreadable.set(dir, (error as NodeJS.ErrnoException).code ?? 'unknown error')
        return []
    }
    const inside = new Set(ancestors).add(real)
    const out: string[] = []
    // Sorted, so what the walk finds never depends on the filesystem's entry order.
    const entries = listed.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const entry of entries) {
        const full = path.join(dir, entry.name)
        const linked = entry.isSymbolicLink() && isDirectoryTarget(full)
        if (entry.isDirectory() || linked) {
            if (!descend(entry.name)) continue
            // A directory reached through a link that was already walked is not walked again (two links per level would
            // make the walk exponential in the depth), but every file found there is reported again at THIS path too:
            // Next serves it at both, and an exemption is judged by path.
            const target = linked ? realpathOrUndefined(full) : undefined
            const prior = target === undefined || inside.has(target) ? undefined : walked.get(target)
            if (prior) {
                out.push(...prior.files.map((file) => path.join(full, path.relative(prior.base, file))))
                continue
            }
            const files = walkFiles(full, accept, descend, inside, walked, unreadable)
            const walkedReal = realpathOrUndefined(full)
            if (walkedReal !== undefined) walked.set(walkedReal, { base: full, files })
            out.push(...files)
        } else if (accept(entry.name)) out.push(full)
    }
    return out.sort()
}

/** A path's real path, or undefined when it cannot be resolved (the walk reports such a directory itself). */
/**
 * A file's real path in the file system's own spelling (`realpathSync.native`: the case it has on disk, on a
 * case-insensitive volume or a Windows drive letter too), or undefined where it does not exist. TypeScript's resolver
 * answers a symbolic link's target this way, and JavaScript's `realpathSync` keeps the case it was handed, so two
 * paths to one file compare equal only when both come from here (`RootScanner.sameModule`).
 */
function canonicalPath(file: string): string | undefined {
    try {
        return realpathSync.native(file)
    } catch {
        return undefined
    }
}

function realpathOrUndefined(file: string): string | undefined {
    try {
        return realpathSync(file)
    } catch {
        return undefined
    }
}

/** Whether a symbolic link leads to a directory; false for a dangling one. */
function isDirectoryTarget(link: string): boolean {
    try {
        return statSync(link).isDirectory()
    } catch {
        return false
    }
}

/** A source file Next could compile into the app, by extension. Declaration files hold no code. */
function isSourceFile(name: string): boolean {
    return /\.(?:[cm]?[jt]sx?)$/.test(name) && !/\.d\.[cm]?ts$/.test(name)
}

/** Whether `statements` (of `sf`) open with a `'use server'` directive (`hasDirective`). */
function hasUseServer(sf: ts.SourceFile, statements: readonly ts.Statement[]): boolean {
    return hasDirective(sf, statements, 'use server')
}

/**
 * Whether `statements` (of `sf`) open with the directive `text`: a string-literal statement in the prologue whose RAW
 * source text is `'text'` or `"text"`. As ECMAScript matches `'use strict'`, an escaped or continued one
 * (`'use\x20server'`) is a prologue string but not the directive, so it is matched by its source, not its value; the
 * text pre-filter of `declaresServerActions` then agrees with it.
 */
function hasDirective(sf: ts.SourceFile, statements: readonly ts.Statement[], text: string): boolean {
    for (const statement of statements) {
        if (!ts.isExpressionStatement(statement) || !ts.isStringLiteral(statement.expression)) return false
        const raw = sf.text.slice(statement.expression.getStart(sf), statement.expression.end)
        if (raw === `'${text}'` || raw === `"${text}"`) return true
    }
    return false
}

/** Whether the file declares any Server Action: a file-level `'use server'`, or one opening a function's body. */
function declaresServerActions(file: string): boolean {
    let text: string
    try {
        text = readFileSync(file, 'utf8')
    } catch {
        // A dangling link (an editor's lockfile, `.#page.tsx -> user@host.pid`): nothing there to serve or to read.
        return false
    }
    if (!text.includes('use server')) return false
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.ESNext, false)
    let found = hasUseServer(sf, sf.statements)
    const visit = (node: ts.Node): void => {
        if (found) return
        if (ts.isFunctionLike(node) && 'body' in node && node.body && ts.isBlock(node.body)) {
            if (hasUseServer(sf, node.body.statements)) found = true
        }
        ts.forEachChild(node, visit)
    }
    if (!found) visit(sf)
    return found
}

export interface ScannedAction {
    root: string
    /** Path relative to the root's `dir`, `/`-separated. */
    rel: string
    file: string
    /** The action's name: its export name, or `<function name or "inline"> (line N)` for an inline one. */
    name: string
    handler: Handler
}

/**
 * Every Server Action under `root.dir`, each analysed as a mutating handler (verb `action`). A Server Action is
 * a POST endpoint Next exposes for the function, so it must reach `authorize` by the same rules as a route's
 * POST, and no exemption applies to one (the exemption map names route paths). Two kinds: every export of a file
 * that opens with `'use server'`, and every function whose own body opens with it. `node_modules` is not walked.
 */
export function scanServerActions(root: ScanRoot, options: ScanOptions = {}): ScannedAction[] {
    const authorizeModules = options.authorizeModules ?? ['@sssb/kit/authz/authorize']
    const scanner = new RootScanner(root, authorizeModules)
    const unreadable = new Map<string, string>()
    const files = walkFiles(
        root.dir,
        isSourceFile,
        (name) => name !== 'node_modules',
        new Set(),
        new Map(),
        unreadable,
    ).filter(declaresServerActions)
    const actions: ScannedAction[] = files.flatMap((file) =>
        scanner.actions(file).map(({ name, handler }) => ({
            root: root.label,
            rel: path.relative(root.dir, file).split(path.sep).join('/'),
            file,
            name,
            handler,
        })),
    )
    for (const [dir, code] of unreadable) {
        actions.push({
            root: root.label,
            rel: path.relative(root.dir, dir).split(path.sep).join('/'),
            file: dir,
            name: '*',
            handler: { verb: 'action', refusal: unreadableRefusal(code) },
        })
    }
    return actions
}

/**
 * Build and test output a generated workspace's `.gitignore` names, at any depth. A bundler can keep a `'use server'`
 * directive as the first statement of what it writes there, which is not the app's source: judging it would make the
 * check's verdict depend on whether a build had run.
 */
const BUILD_OUTPUT_DIRS: ReadonlySet<string> = new Set([
    'build',
    'cdk.out',
    'coverage',
    'dist',
    'dist-demo',
    'out',
    'playwright-report',
    'storybook-static',
    'test-results',
])

/**
 * Files in `appDir` but outside its `src` (and outside `node_modules`, dot-directories such as a build's `.next`, and
 * BUILD_OUTPUT_DIRS) that declare Server Actions. The scan judges actions only under `src`, so one elsewhere would go
 * unchecked. A directory it cannot read goes in `unreadable`, with its error code.
 */
export function serverActionFilesOutsideSrc(appDir: string, unreadable: Map<string, string> = new Map()): string[] {
    const keep = (name: string) => name !== 'node_modules' && !name.startsWith('.') && !BUILD_OUTPUT_DIRS.has(name)
    if (!existsSync(appDir)) return []
    let entries: Dirent[]
    try {
        entries = readdirSync(appDir, { withFileTypes: true })
    } catch (error) {
        unreadable.set(appDir, (error as NodeJS.ErrnoException).code ?? 'unknown error')
        return []
    }
    return entries
        .flatMap((entry) => {
            const full = path.join(appDir, entry.name)
            if (entry.name === 'src' || !keep(entry.name)) return []
            if (entry.isDirectory() || (entry.isSymbolicLink() && isDirectoryTarget(full))) {
                return walkFiles(full, isSourceFile, keep, new Set(), new Map(), unreadable)
            }
            return isSourceFile(entry.name) ? [full] : []
        })
        .filter(declaresServerActions)
        .sort()
}

/** Why a Server Action fails the scan, or undefined if it passes. No exemption applies to one. */
export function judgeServerAction(action: ScannedAction): string | undefined {
    const where = `${action.root}: ${action.rel} Server Action \`${action.name}\``
    if (action.handler.refusal !== undefined) {
        return `${where} cannot be checked: ${action.handler.refusal}. The scan fails a handler it cannot follow rather than pass it.`
    }
    if (action.handler.facts.reachesAuthorize) return undefined
    return (
        `${where} does not reach authorize(...) on its own path. A Server Action is a POST endpoint Next exposes ` +
        `for the function, whoever renders the form that calls it, so it is judged as a route's POST is, and no ` +
        `exemption applies to it. A call in a dead branch, an uncalled function or another module does not count, nor ` +
        `does one whose denial cannot reach the action: in an async function or a callback whose promise it neither ` +
        `awaits nor returns, or in a try whose catch does not rethrow (the useActionState shape, ` +
        `\`try { authorize(...); … } catch (e) { return { error } }\`, swallows the denial). Call authorize(...) first, ` +
        `before any try but one whose catch always rethrows (\`catch (error) { throw error instanceof ForbiddenError ? ` +
        `new NotFoundError() : error }\`, the app guide's shape for a two-sided subject), or in a function in this file ` +
        `that it calls, awaiting it if it is async.` +
        actorNote(action.handler.facts)
    )
}

/**
 * What a failure adds when the handler does call `authorize(...)`, but no call counted for its actor (the header's
 * "WHOSE ACTOR"): each refused call, and how to resolve the caller instead. Empty when there is none.
 */
function actorNote(facts: HandlerFacts): string {
    const refusals = facts.actorRefusals ?? []
    if (facts.reachesAuthorize || refusals.length === 0) return ''
    return (
        ` It does call authorize(...), but not with the caller it resolved for this request: ${refusals.join('; ')}. ` +
        `Resolve the caller inside the handler or the action, \`const user = await auth.requireUser()\` (or ` +
        `\`auth.getCurrentUser()\`), through \`abilityActorFromUser\` over that user, or with a helper imported from ` +
        `another module that is handed nothing of the request (no parameter, body, \`headers()\` or \`cookies()\`); ` +
        `the \`actor\` of SSSB's \`withServiceCaller\` and a module-level value count too. A route whose caller may be a person ` +
        `with a token of the app's own in a header resolves them with \`requirePersonCaller(request, verifier)\` ` +
        `(\`@sssb/kit/server-lib/person-caller\`), its verifier imported from another module. Never authorize a parameter of the ` +
        `handler or the action (the client supplies it), another wrapper's parameter, a value read from the request, or ` +
        `one captured from an enclosing function: an inline 'use server' function that closes over the page's \`user\` ` +
        `replays the person as they were when the page rendered.` +
        (refusals.some((refusal) => refusal.includes(ORG_REFUSAL))
            ? ` Judge a session's person in their session's active org, \`user.orgSlug\` or the id the kit's lookups ` +
              `resolve for it (\`orgIdForSlug(db, tenantId, user.orgSlug)\`), never an org the request names: their role ` +
              `is the one they hold in that org (safeinsights/sssb#377).`
            : '')
    )
}

// ---------------------------------------------------------------------------------------------------------
// Policy: exemptions and the gates they rest on.
// ---------------------------------------------------------------------------------------------------------

export interface Exemption {
    reason: string
    /** The gate the reason rests on. Checked on every exempted handler, per verb, in every root. */
    mustMatch: Gate
}

export interface ScanPolicy {
    /** Exemptions by path prefix, relative to a root's `exemptDir`. */
    exemptPrefixes: Readonly<Record<string, Exemption>>
    /** Exemptions by exact path. An exact entry wins over a prefix. */
    exemptFiles: Readonly<Record<string, Exemption>>
    /** Gates a non-exempt handler under a prefix must pass IN ADDITION to reaching `authorize`. */
    requiredAlongside: Readonly<Record<string, Exemption>>
    /** Appended to the "does not reach authorize" failure. */
    hint?: string | undefined
    /**
     * The cross-site guard every mutating route handler must open with (`HandlerFacts.reachesCrossSiteGuard`), whatever
     * its authorization exemption says, unless its route is a machine caller's under one of `exemptPrefixes` or
     * `exemptFiles` and passes that entry's gate. Absent: not checked.
     */
    mutationGuard?: MutationGuard | undefined
}

export interface MutationGuard {
    /** Why a mutation needs the guard: the failure says it. */
    reason: string
    /** Routes a machine authenticates, by path prefix, each with the gate that proves it. */
    exemptPrefixes: Readonly<Record<string, Exemption>>
    /** The same, by exact path. An exact entry wins over a prefix. */
    exemptFiles: Readonly<Record<string, Exemption>>
}

/**
 * The exemption for `rel`: its exact entry, else the first prefix it sits under. An exact entry wins over its prefix,
 * with one exception: given a mutating `verb`, an entry whose gate is `reads-only` applies to reads only, so the lookup
 * goes on past it (to the prefix an exact entry sits under, whose gate then judges the mutation).
 */
export function exemptionFor(policy: ScanPolicy, rel: string, verb?: string): Exemption | undefined {
    const applies = (exemption: Exemption | undefined): exemption is Exemption =>
        exemption !== undefined && (exemption.mustMatch.kind !== 'reads-only' || verb === undefined || isReadVerb(verb))
    const exact = policy.exemptFiles[rel]
    if (applies(exact)) return exact
    const prefix = Object.keys(policy.exemptPrefixes).find(
        (p) => rel.startsWith(p) && applies(policy.exemptPrefixes[p]),
    )
    return prefix === undefined ? undefined : policy.exemptPrefixes[prefix]
}

function requiredFor(policy: ScanPolicy, rel: string): Exemption | undefined {
    const prefix = Object.keys(policy.requiredAlongside).find((p) => rel.startsWith(p))
    return prefix === undefined ? undefined : policy.requiredAlongside[prefix]
}

/** Whether `facts` pass `gate`. A `reads-only` gate holds only for a read `verb`, so it needs one. */
export function gateHolds(gate: Gate, facts: HandlerFacts, verb?: string): boolean {
    switch (gate.kind) {
        case 'reads-only':
            return (
                verb !== undefined &&
                isReadVerb(verb) &&
                facts.outsideNames !== null &&
                [...facts.outsideNames].every((name) => isPinned(gate, name, facts))
            )
        case 'wrapped-by':
            return facts.wrappedBy !== null && gate.callees.includes(facts.wrappedBy)
        case 'calls':
            return gate.callees.some((callee) =>
                typeof callee === 'string'
                    ? facts.calls.has(callee)
                    : (facts.kitCalls?.has(kitCalleeKey(callee)) ?? false),
            )
        case 'opens-with-simulated-404':
            return facts.opensWithSimulated404
    }
}

/** The module a `reads-only` gate pins `name` to, or undefined when it does not list the name. */
function pinOf(gate: Extract<Gate, { kind: 'reads-only' }>, name: string): string | undefined {
    return Object.hasOwn(gate.names, name) ? gate.names[name] : undefined
}

/** Whether a `reads-only` gate lists `name`, and every import of it the handler makes is from the module it pins. */
function isPinned(gate: Extract<Gate, { kind: 'reads-only' }>, name: string, facts: HandlerFacts): boolean {
    const pin = pinOf(gate, name)
    const sources = facts.outsideSources?.get(name)
    return (
        pin !== undefined && sources !== undefined && sources.length > 0 && sources.every((s) => s.pins.includes(pin))
    )
}

/**
 * What a read named that a `reads-only` gate does not allow, for its failure: the names it does not list, and each
 * listed name imported from another module than its pin, with the module it came from.
 */
function readsOnlyShortfall(gate: Extract<Gate, { kind: 'reads-only' }>, facts: HandlerFacts): string {
    const names = [...(facts.outsideNames ?? [])]
    const unlisted = names.filter((n) => pinOf(gate, n) === undefined)
    const elsewhere = names.flatMap((n) => {
        const pin = pinOf(gate, n)
        if (pin === undefined) return []
        const sources = facts.outsideSources?.get(n) ?? []
        if (sources.length === 0)
            return [`\`${n}\` from a module the scan could not place, which the gate pins to ${pin}`]
        return sources
            .filter((source) => !source.pins.includes(pin))
            .map((source) => `\`${n}\` from ${describeSource(source)}, which the gate pins to ${pin}`)
    })
    return [
        ...(unlisted.length > 0
            ? [`it names ${unlisted.map((n) => `\`${n}\``).join(', ')}, which the gate does not list`]
            : []),
        ...(elsewhere.length > 0 ? [`it imports ${elsewhere.join('; ')}`] : []),
    ].join('; and ')
}

/** An import's module as a failure names it: the specifier, and the file it lands on in the app, if it does. */
export function describeSource(source: ImportSource): string {
    if (!source.resolves) {
        return `'${source.specifier}' (a module that does not resolve: install it, or check the specifier)`
    }
    const [file] = source.pins.filter((pin) => pin !== source.specifier)
    if (file !== undefined) return `'${source.specifier}' (${file})`
    return source.pins.includes(source.specifier)
        ? `'${source.specifier}'`
        : `'${source.specifier}' (a module no pin can name: outside the app, or through a node_modules nearer the file)`
}

export function describeGate(gate: Gate): string {
    const names = (callees: readonly (string | KitCallee)[]) =>
        callees.map((c) => (typeof c === 'string' ? `${c}(…)` : describeKitCallee(c))).join(' or ')
    switch (gate.kind) {
        case 'wrapped-by':
            return `the handler is itself a call to an imported ${names(gate.callees)}, as in \`export const <VERB> = ${gate.callees[0]}(…)\``
        case 'calls':
            return gate.callees.every((c) => typeof c !== 'string')
                ? `the handler reaches a call to ${names(gate.callees)} on its own path, known by the file its ` +
                      "import lands on, never by its name: a function of the app's own, or one it re-exports, under " +
                      'that name is not it'
                : `the handler reaches a call to an imported ${names(gate.callees)} on its own path`
        case 'reads-only':
            return (
                `the handler is a read (GET, HEAD or OPTIONS, or a page's export) that names nothing from outside itself but inert values ` +
                `and ${Object.entries(gate.names)
                    .map(([name, module]) => `\`${name}\` from ${module}`)
                    .join(', ')} (no other import or helper, and no global ` +
                `off the inert list, such as fetch or process)`
            )
        case 'opens-with-simulated-404':
            return (
                'the handler takes no parameter that runs code (a default) and opens with ' +
                '`if (!isSimulated) return new Response(null, { status: 404 })` (an imported ' +
                '`isSimulated`, and a branch that only returns or throws a response built from inert values: ' +
                '`new Response(…)` or `Response.json(…)` with literal arguments, or `throw new NotFoundError(…)` imported ' +
                "from @sssb/kit/ports/errors. Next's `notFound()` (next/navigation) and an options object held in a " +
                'variable, `new Response(null, NOT_FOUND)`, are refused: the scan cannot see that either runs nothing)'
            )
    }
}

/** Why `handler` fails the scan, or undefined if it passes. */
export function judge(route: ScannedRoute, handler: Handler, policy: ScanPolicy): string | undefined {
    const where = `${route.root}: ${route.rel}${route.written === undefined ? '' : ` (at ${route.written})`} ${handler.verb}`
    if (handler.refusal !== undefined) {
        return `${where} cannot be checked: ${handler.refusal}. The scan fails a handler it cannot follow rather than pass it.`
    }
    if (route.page) return judgePage(route, handler.facts, handler.verb, policy, where)
    // Before any authorization exemption: the guard is about who sent the request, not what it may do, so a route
    // exempt from authorize(...) for a session's own action (`auth/org/route.ts`, `profile/route.ts`) needs it too.
    const unguarded = judgeCrossSite(route, handler.verb, handler.facts, policy, where)
    if (unguarded !== undefined) return unguarded
    // An exemption is an alternative to authorize(...), never a ban on it: a handler under an exempted path that
    // does not pass the gate is judged like any other, so one that authorizes passes.
    const exemption = exemptionFor(policy, route.rel, handler.verb)
    if (exemption && gateHolds(exemption.mustMatch, handler.facts, handler.verb)) return undefined
    // A read that names nothing but inert values and its request reads no data, so it has nothing to authorize, and a
    // gate required alongside (`service/`'s caller-verifying wrapper, which builds the actor a read would authorize)
    // has nothing to add: it passes before that gate is asked for (an inline-headers CORS preflight under `service/`).
    const read = isReadVerb(handler.verb)
    if (read && handler.facts.readsNothing) return undefined
    const required = requiredFor(policy, route.rel)
    if (required && !gateHolds(required.mustMatch, handler.facts, handler.verb)) {
        return `${where} must also satisfy: ${describeGate(required.mustMatch)}. ${required.reason}`
    }
    if (!handler.facts.reachesAuthorize && exemption) {
        const gate = exemption.mustMatch
        const facts = handler.facts
        // What a reads-only read did that its gate does not allow, named, so the author can see which name to drop.
        const why =
            gate.kind !== 'reads-only'
                ? ''
                : facts.outsideNames === null
                  ? ` It cannot pass one: ${facts.outsideRefusal ?? 'it does something no name can excuse'}.`
                  : ` ${capitalize(readsOnlyShortfall(gate, facts))}.`
        // A read the webhook guard does not cover (a provider's handshake) has one other way through.
        const hint =
            read && gate.kind !== 'reads-only' && route.rel.startsWith('webhooks/')
                ? ` A read here that reads nothing org-scoped (a provider's verification handshake) can instead have a ` +
                  `reads-only entry for its own file in the app's authz-exemptions.mjs.`
                : ''
        return (
            `${where} sits under an exemption that holds only when ${describeGate(gate)}, and this ` +
            `handler does not: the exemption's justification does not hold here.${why} Add the gate to THIS handler, ` +
            `or call authorize(...). (A string, a comment, a look-alike, or the gate on another verb does not count.)` +
            hint +
            actorNote(facts)
        )
    }
    if (!handler.facts.reachesAuthorize && read) {
        return (
            `${where} exports a read handler that does not reach authorize(...) on its own path, and the route is not ` +
            `in the exemption map. A read authorizes as a mutation does, \`authorize(user, orgId, 'read', subject)\`: ` +
            `the session's org says where a person is placed, not that they may read there (the role \`none\` is placed ` +
            `with no standing). Only authorize(...) counts: a non-throwing check such as canInActiveOrg does not. A ` +
            `read handler passes without it only when it reads nothing: it names nothing from outside itself but inert ` +
            `globals (Response, Date, URL, JSON), a const holding a primitive (write an object's values inline), ` +
            `NextResponse (next/server), redirect, permanentRedirect and notFound (next/navigation), and appMode and ` +
            `isSimulated, so no other import, no helper, fetch or process.env, and works only on its request. The ` +
            `same reachability rules apply as for a ` +
            `mutation: a call in a string, a dead branch, an uncalled function or another module does not count, nor ` +
            `does one whose denial cannot reach the handler. Call authorize(...) in this handler (a self-only read ` +
            `authorizes its self-only subject), or, only if it reads nothing org-scoped, ` +
            (route.rel.startsWith('../')
                ? `name it in the app's authz-exemptions.mjs under \`outsideApi\` (keys relative to src/app), with ` +
                  `a \`reads-only\` gate mapping each import it reads to its module, the only gate a route outside src/app/api can ` +
                  `match.`
                : `name a justified exemption, with the gate it passes, in the app's authz-exemptions.mjs (a ` +
                  `\`reads-only\` gate maps each import a read may name to its module).`) +
            (policy.hint ? ` ${policy.hint}` : '') +
            actorNote(handler.facts)
        )
    }
    if (!handler.facts.reachesAuthorize) {
        return (
            `${where} exports a mutating handler that does not reach authorize(...) on its own path, and the route is ` +
            `not in the exemption map. A call in a string, a comment, another handler, a dead branch, an uncalled ` +
            `function or another module does not count, nor does one whose denial cannot reach the handler: in an ` +
            `async function or a callback whose promise the handler neither awaits nor returns, in a callback handed ` +
            `to a function of this file, or in a try whose catch does not rethrow. Call authorize(...) in this handler ` +
            `(or in a function in this file that it calls, awaiting it if it is async), or, only if it is genuinely ` +
            `not a per-actor product mutation, add a justified exemption.` +
            (policy.hint ? ` ${policy.hint}` : '') +
            actorNote(handler.facts)
        )
    }
    return undefined
}

/** Why a mutating handler fails the policy's cross-site guard (`ScanPolicy.mutationGuard`), or undefined. */
function judgeCrossSite(
    route: ScannedRoute,
    verb: string,
    facts: HandlerFacts,
    policy: ScanPolicy,
    where: string,
): string | undefined {
    const guard = policy.mutationGuard
    if (guard === undefined || isReadVerb(verb) || facts.reachesCrossSiteGuard) return undefined
    const exact = guard.exemptFiles[route.rel]
    const prefix = Object.keys(guard.exemptPrefixes).find((p) => route.rel.startsWith(p))
    const exemption = exact ?? (prefix === undefined ? undefined : guard.exemptPrefixes[prefix])
    if (exemption !== undefined && gateHolds(exemption.mustMatch, facts, verb)) return undefined
    const notMachine =
        exemption === undefined
            ? ''
            : ` Its path is a machine caller's (${exemption.reason}), but the handler does not pass that entry's gate: ` +
              `${describeGate(exemption.mustMatch)}.`
    return (
        `${where} is a mutation that does not open with the cross-site guard. Its first statement (after an opening ` +
        `simulated-mode 404 with no else) must be \`return withPortErrors(request, async () => …)\`, passing the ` +
        `handler's own first parameter, where withPortErrors is imported (the app's, from its ` +
        `src/app/api/respond.ts) and itself opens with the guard on its first parameter, or the guard itself: ` +
        `\`const refused = refuseCrossSite(request)\` then \`if (refused) return refused\` (refuseCrossSite from ` +
        `@sssb/kit/server-lib/cross-site). A handler that opens with the simulated-mode 404 and must take a form (a ` +
        `stand-in for something a browser posts one to) may use \`refuseCrossSiteAcceptingForms\` in that idiom ` +
        `instead, right after the 404; no other handler may. ${guard.reason}` +
        `${notMachine} If your withPortErrors was written before the guard, copy the guard's two lines in as its first ` +
        `statements, as SSSB's starter has them. Nothing may run before the guard: a body read, a write, a branch that ` +
        `returns early, a Request built anew, a parameter default, an argument to the wrapper other than a function or a ` +
        `name, or a refusal that is logged or dropped does not count.`
    )
}

/**
 * A page's export, judged as a read (safeinsights/sssb#221): it passes by reaching `authorize`, by reading nothing
 * (with the page allowances, `outsideNamesOf`), or by an exemption whose gate is `reads-only` and holds. No other gate
 * kind applies to a page: each proves a route's shape (a webhook wrapper, a port call, a simulated-mode 404), not a
 * render's. A gate a prefix requires alongside (`service/`) is required of a page under it too.
 */
function judgePage(
    route: ScannedRoute,
    facts: HandlerFacts,
    verb: string,
    policy: ScanPolicy,
    where: string,
): string | undefined {
    // A page under an intercepting segment is also served at the URL it intercepts, so no path-keyed entry applies to it.
    const found = route.intercepting ? undefined : exemptionFor(policy, route.rel, verb)
    const exemption = found?.mustMatch.kind === 'reads-only' ? found : undefined
    if (exemption && gateHolds(exemption.mustMatch, facts, verb)) return undefined
    const required = requiredFor(policy, route.rel)
    if (required && !gateHolds(required.mustMatch, facts, verb)) {
        return `${where} must also satisfy: ${describeGate(required.mustMatch)}. ${required.reason}`
    }
    if (facts.reachesAuthorize || facts.readsNothing) return undefined
    const names = facts.outsideNames
    const gate = exemption?.mustMatch.kind === 'reads-only' ? exemption.mustMatch : undefined
    const what =
        names === null
            ? (facts.outsideRefusal ?? 'it does something no name can excuse')
            : gate !== undefined
              ? readsOnlyShortfall(gate, facts)
              : `it names ${[...names].map((n) => `\`${n}\``).join(', ')}`
    if (exemption) {
        return (
            `${where} is a page export (a read) under an exemption that holds only when ` +
            `${describeGate(exemption.mustMatch)}, and this one does not: ${what}. List only what the page reads, if ` +
            `it is genuinely not org-scoped, or call authorize(...) in the page.` +
            actorNote(facts)
        )
    }
    return (
        `${where} is a page export, rendered on the server for every request, that does not reach authorize(...) on ` +
        `its own path, and reads something: ${what}. A page is judged as a read route is: one that reads org-scoped ` +
        `data authorizes the read, \`authorize(user, orgId, 'read', subject)\` (a read of the caller's own things ` +
        `authorizes its self-only subject), because the session's org says where a person is placed, not that they may ` +
        `read there (the role \`none\` is placed with no standing). Load the data in the page and authorize there: a ` +
        `component that loads its own data is out of the scan's sight. A page reads nothing when it names nothing from ` +
        `outside itself but the inert values a read route may name, ${describePageAllowance()}, a component it only ` +
        `renders as a JSX tag from a 'use client' module or a package (a server component of the app's own is named), ` +
        `a component of its own file it only renders (which is read as part of it), what it loads with ` +
        `\`import()\` from such a module only to render it, and an imported Server Action (from a 'use server' module ` +
        `under src, judged on its own) it only hands on as a JSX attribute's value, \`action={save}\`, never calls. ` +
        (route.intercepting
            ? `It is under an intercepting segment (\`(.)x\`), which Next also serves at the URL it intercepts, so no ` +
              `exemption applies to it: authorize, or read nothing.`
            : `Only if it reads nothing org-scoped, name it in the app's authz-exemptions.mjs under \`outsideApi\` (keys ` +
              `relative to src/app), with a \`reads-only\` gate mapping each import it reads to its module.`) +
        actorNote(facts)
    )
}

function capitalize(text: string): string {
    return text.charAt(0).toUpperCase() + text.slice(1)
}

/** The page allow-list, as a failure message names it: built from PAGE_IMPORTS and PAGE_MEMBERS, so it cannot drift. */
function describePageAllowance(): string {
    const imports = Object.entries(PAGE_IMPORTS).map(
        ([module, names]) => `${names.map((n) => `\`${n}\``).join(', ')} (${module})`,
    )
    const members = Object.entries(PAGE_MEMBERS).flatMap(([module, objects]) =>
        Object.entries(objects).map(
            ([name, allowed]) =>
                `${Object.entries(allowed)
                    .map(([member, use]) => `\`${name}.${member}${use === 'call' ? '()' : ''}\``)
                    .join(', ')} (${module}; \`${name}\` itself, or any other member of it, is not)`,
        ),
    )
    return [...imports, ...members].join(', ')
}

// ---------------------------------------------------------------------------------------------------------
// Analysis.
// ---------------------------------------------------------------------------------------------------------

interface Source {
    fileName: string
    sf: ts.SourceFile
    checker: ts.TypeChecker
    /** Symbols the file assigns to (`POST = …`, `check = …`, `x++`): never trusted as a handler or helper. */
    reassigned: ReadonlySet<ts.Symbol>
}

/** What an exported name is bound to. */
type Binding =
    | { kind: 'decl'; src: Source; decl: ts.Declaration }
    | { kind: 'module'; src: Source; specifier: string; name: string }
    | { kind: 'refused'; reason: string }

/** A handler resolved to code: a function Next calls, or a call whose result Next calls. */
type HandlerNode = { src: Source; fn: ts.FunctionLikeDeclaration } | { src: Source; call: ts.CallExpression }

type Refusal = { reason: string }

// Parse and bind one file at a time: no lib, no import resolution. Every question asked of the checker is
// about a binding in the file itself; following an import is this module's job, done explicitly below.
const ANALYSIS_OPTIONS: ts.CompilerOptions = {
    noResolve: true,
    noLib: true,
    types: [],
    allowJs: true,
    jsx: ts.JsxEmit.Preserve,
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
    noEmit: true,
}

const DEFAULT_RESOLUTION: ts.CompilerOptions = {
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    allowJs: true,
}

class RootScanner {
    private readonly sources = new Map<string, Source | string>()
    private readonly resolution: ts.CompilerOptions
    private readonly authorizeModules: readonly string[]
    private readonly crossSite: CrossSiteGuardNames
    /** Whether a guard wrapper's declaration reaches the guard, by declaration (`wrapperGuards`). */
    private readonly guardingWrappers = new Map<ts.Node, boolean>()
    private readonly appDir: string
    /** The directory the tsconfig's `paths` are measured from (its `baseUrl`, else its own directory). */
    private readonly pathsBase: string
    /** `@sssb/kit`'s real package directory as the app resolves it, or undefined where it does not. */
    private readonly kitDir: string | undefined
    /** The app directory's real path, which an installed package's `node_modules` sits at or above. */
    private readonly appReal: string
    /** Whether the app may sit inside the package a spelled module resolves into (`ScanRoot.insideKit`). */
    private readonly insideKit: boolean
    /** Each spelled module's file as it resolves from the app's directory, by real path (`kitFileOf`). */
    private readonly kitFiles = new Map<string, string | undefined>()
    /** Each import's file as the app resolves it, by importing file and specifier, by real path (`importedFile`). */
    private readonly importedFiles = new Map<string, string | undefined>()
    /** Whether a component, by importing file, specifier and exported name, is one a page may render out of sight. */
    private readonly renderable = new Map<string, boolean>()

    constructor(
        root: ScanRoot,
        authorizeModules: readonly string[],
        crossSite: CrossSiteGuardNames = CROSS_SITE_GUARD,
    ) {
        this.authorizeModules = authorizeModules
        this.crossSite = crossSite
        this.resolution = root.tsconfig ? readCompilerOptions(root.tsconfig) : DEFAULT_RESOLUTION
        this.appDir = path.resolve(root.appDir ?? root.dir)
        this.pathsBase = this.resolution.baseUrl ?? (root.tsconfig ? path.dirname(root.tsconfig) : this.appDir)
        // An app inside the kit's own package directory (or the kit itself) is the kit's code, not an adopter of it.
        const kit = kitPackageDir(this.appDir)
        const app = realpathOrUndefined(this.appDir) ?? this.appDir
        this.kitDir = kit !== undefined && (app === kit || app.startsWith(kit + path.sep)) ? undefined : kit
        this.appReal = app
        this.insideKit = root.insideKit === true
    }

    /**
     * The name a wrapper call's gate is matched against (`gateName`), but for `withServiceCaller`: SSSB's, pinned to
     * its file (`isKitServiceCaller`), under any local name, and never a wrapper of the app's own that takes its name
     * (safeinsights/sssb#942), which matches no gate.
     */
    private wrapperName(src: Source, callee: ts.Expression): string | null {
        if (isKitServiceCaller(src, callee, (s, specifier, spelled) => this.sameModule(s, specifier, spelled))) {
            return SERVICE_CALLER.name
        }
        const name = gateName(src, callee)
        return name === undefined || name === SERVICE_CALLER.name ? null : name
    }

    /**
     * Whether `specifier`, imported by `from`, is the module `spelled` (`@sssb/kit/authz/authorize`), by the file it
     * lands on, never by its spelling (see the header, "A MODULE IS ITS FILE"). Fails closed: a module that does not
     * resolve from the app, one that resolves to the app's own code (`isAppsOwn`, unless `insideKit`), a bare specifier
     * of another package's name, one that does not land on the same real file, and one that could load another file
     * (`lexicalFile`, `importedFile`: a bundler may pick an `authorize.js` beside the `authorize.ts` TypeScript reads)
     * all answer false. Every path is compared on
     * the file system's own spelling (`canonicalPath`), so an app directory written in another case, or a drive letter
     * in another case, does not turn a linked kit's handler red.
     */
    sameModule(from: Source, specifier: string, spelled: string): boolean {
        const target = this.kitFileOf(spelled)
        if (target === undefined) return false
        if (RELATIVE_SPECIFIER.test(specifier)) return lexicalFile(from.fileName, specifier) === target
        return (
            packageNameOf(specifier) === packageNameOf(spelled) &&
            this.importedFile(from.fileName, specifier, target) === target
        )
    }

    /**
     * The real path of the file `spelled` resolves to from the app's directory (`pinnedResolve`), or undefined where it
     * does not resolve, or resolves to the app's own code (`isAppsOwn`) and the root is not `insideKit` (cached).
     */
    private kitFileOf(spelled: string): string | undefined {
        if (!this.kitFiles.has(spelled)) {
            const file = pinnedResolve(this.appDir, spelled)
            const own = file !== undefined && isAppsOwn(canonicalPath(this.appDir) ?? this.appReal, file)
            this.kitFiles.set(spelled, own && !this.insideKit ? undefined : file)
        }
        return this.kitFiles.get(spelled)
    }

    /**
     * The key (`kitCalleeKey`) of the kit's function `callee` calls, or undefined where it calls none: its head must be
     * a value import (named, default, or a namespace import whose first member is the export) whose module lands, by the
     * rule `sameModule` applies, on a file of `@sssb/kit`'s package directory as the app resolves it (`kitFileOf`, so not
     * the app's own code unless `insideKit`), outside any `node_modules` in it. A relative specifier counts only written
     * in a file of that directory (the kit's own source, `./cli-login`), and lands by its own path (`lexicalFile`); a bare one only when it names `@sssb/kit` and
     * resolves through its `exports` map to the file it lands on from the app (`importedFile`), so an unpublished module
     * is reached only from inside the kit. The name is the one the file exports, whatever the local alias; a barrel that
     * re-exports it is the barrel (safeinsights/sssb#1001).
     */
    kitCallKey(src: Source, callee: ts.Expression): string | undefined {
        const members: string[] = []
        let head = unwrap(callee)
        while (ts.isPropertyAccessExpression(head)) {
            if (!ts.isIdentifier(head.name)) return undefined
            members.unshift(head.name.text)
            head = unwrap(head.expression)
        }
        if (!ts.isIdentifier(head)) return undefined
        const imported = valueImportOf(declarationOf(src, head))
        if (!imported) return undefined
        const name = imported.kind === 'namespace' ? members.shift() : imported.name
        if (name === undefined) return undefined
        const root = this.kitFileOf('@sssb/kit/package.json')
        if (root === undefined) return undefined
        const kitDir = path.dirname(root)
        let file: string | undefined
        // A relative specifier counts only from the kit's own source: an app's relative path into the kit's files
        // (through its node_modules) would reach a module the kit does not publish without being the kit's handler.
        if (RELATIVE_SPECIFIER.test(imported.module)) {
            const importer = canonicalPath(src.fileName) ?? src.fileName
            file = isWithin(importer, kitDir) ? lexicalFile(src.fileName, imported.module) : undefined
        } else if (packageNameOf(imported.module) === '@sssb/kit') {
            const target = this.kitFileOf(imported.module)
            file =
                target !== undefined && this.importedFile(src.fileName, imported.module, target) === target
                    ? target
                    : undefined
        }
        if (file === undefined || !isWithin(file, kitDir)) return undefined
        const rel = path.relative(kitDir, file).split(path.sep)
        if (rel.includes('node_modules')) return undefined
        return `${rel.join('/')}#${[name, ...members].join('.')}`
    }

    /**
     * The real path of the one file the bare `specifier`, imported by `importer`, resolves to with the app's resolution
     * (its tsconfig's `paths` included), or undefined where it does not resolve, resolves through another package's
     * `package.json` (whose `types` may name one file and its `main` another), could load another file
     * (`moduleCandidates`), or comes from a `node_modules` where a nearer copy of the package could answer it
     * (`installedFrom`: a nested `node_modules/@sssb/kit` of the app's own, whose `package.json` TypeScript may follow to
     * the kit's file while a bundler loads its own), or comes through a tsconfig `paths` entry with more than one
     * substitution that loads something (`loadablePathsSubstitutions`: a bundler may take one TypeScript skipped, an
     * `.mjs` it tries and TypeScript does not) (cached).
     */
    private importedFile(importer: string, specifier: string, target: string): string | undefined {
        const key = `${importer}\0${specifier}\0${target}`
        if (!this.importedFiles.has(key)) {
            // From the importer's real path, whose ancestors hold the packages it is installed beside.
            const from = canonicalPath(importer) ?? importer
            const resolved = ts.resolveModuleName(specifier, from, this.resolution, ts.sys).resolvedModule
            const through = resolved?.packageId?.name
            const installed = resolved?.isExternalLibraryImport === true
            this.importedFiles.set(
                key,
                resolved === undefined ||
                    (through !== undefined && through !== packageNameOf(specifier)) ||
                    moduleCandidates(resolved.resolvedFileName).length !== 1 ||
                    (installed && !installedFrom(from, specifier, target)) ||
                    loadablePathsSubstitutions(this.resolution, this.pathsBase, specifier) > 1
                    ? undefined
                    : canonicalPath(resolved.resolvedFileName),
            )
        }
        return this.importedFiles.get(key)
    }

    /**
     * Whether a page may render the component exported as `name` from the module `specifier` names, imported from
     * `from`, as reading nothing (safeinsights/sssb#221): it is declared in a client module (the module that DECLARES it,
     * followed through re-exports, opens with `'use client'`: it runs in the browser, and reaches data only through
     * routes), or it is an installed package's (`isInstalled`: its file's real path runs through a `node_modules` at the
     * app's directory or above it, where a package manager installs, and not through a pnpm `file:` or `link:`
     * dependency) or SSSB's own (`@sssb/kit`'s real package directory, as the app resolves it, so its screens stay out of
     * sight here as for an adopter who installs it; not trusted for an app inside that directory). Anything else, in the
     * app or out of it (a workspace package of the adopter's own, linked or reached by a path or an alias, a
     * `node_modules` folder under the app's `src`), is out of sight only when it is a client module: a server component
     * may load its own data, so the page counts its name. A module that does not resolve, a re-export that cannot be
     * followed or leads back to itself, and a module that could be any of several files, are not either.
     */
    private isRenderable(from: Source, specifier: string, name: string | undefined, seen = new Set<string>()): boolean {
        const key = `${from.fileName}\0${specifier}\0${name ?? '*'}`
        const known = this.renderable.get(key)
        if (known !== undefined) return known
        if (seen.has(key)) return false
        seen.add(key)
        const resolved = ts.resolveModuleName(specifier, from.fileName, this.resolution, ts.sys).resolvedModule
        let answer = false
        if (resolved) {
            const real = realpathOrUndefined(resolved.resolvedFileName)
            const kit = this.kitDir
            if (real !== undefined && this.isInstalled(real)) answer = true
            else if (real !== undefined && kit !== undefined && real.startsWith(kit + path.sep)) answer = true
            else {
                const target = this.resolve(from, specifier)
                if (typeof target === 'string') answer = false
                else if (name === undefined) answer = hasDirective(target.sf, target.sf.statements, 'use client')
                else {
                    // Follow the export to the module that declares it: a server barrel's re-export of a client
                    // component is the client component.
                    const binding = this.exportNamed(target, name, new Set())
                    if (binding?.kind === 'decl')
                        answer = hasDirective(binding.src.sf, binding.src.sf.statements, 'use client')
                    else if (binding?.kind === 'module') {
                        answer = this.isRenderable(binding.src, binding.specifier, binding.name, seen)
                    }
                }
            }
        }
        this.renderable.set(key, answer)
        return answer
    }

    /**
     * Whether a resolved file's real path is an installed package's: it runs through a `node_modules` segment, the
     * directory before the first one is the app's directory or one of its ancestors (where a package manager installs:
     * the app's own, or a workspace root's), and no segment is a pnpm `file:` or `link:` dependency
     * (`.pnpm/<name>@file+…`, `@link+…`), which is the adopter's own code injected or linked. A `node_modules` folder
     * anywhere below the app's directory (under its `src`, say) is the app's code.
     */
    private isInstalled(real: string): boolean {
        const segments = real.split(path.sep)
        const first = segments.indexOf('node_modules')
        if (first < 0 || segments.some((segment) => /@(?:file|link)\+/.test(segment))) return false
        const above = segments.slice(0, first).join(path.sep)
        return this.appReal === above || this.appReal.startsWith(above + path.sep)
    }

    /**
     * The declaration the export `name` of the module `specifier` names, imported from `from`, followed through
     * re-exports to the module that declares it; undefined for a module that does not resolve, a missing export, and a
     * re-export that cannot be followed or leads back to itself.
     */
    private declaringBinding(
        from: Source,
        specifier: string,
        name: string,
    ): { binding: Extract<Binding, { kind: 'decl' }>; exported: string } | undefined {
        let binding: Binding | undefined = { kind: 'module', src: from, specifier, name }
        /** The name the declaring module exports it under: the last link's, after every rename on the way. */
        let exported = name
        const seen = new Set<string>()
        while (binding?.kind === 'module') {
            const target = this.resolve(binding.src, binding.specifier)
            if (typeof target === 'string') return undefined
            const key = `${target.fileName}\0${binding.name}`
            if (seen.has(key)) return undefined
            seen.add(key)
            exported = binding.name
            binding = this.exportNamed(target, binding.name, new Set())
        }
        return binding?.kind === 'decl' ? { binding, exported } : undefined
    }

    /**
     * The pins a `reads-only` gate may give the export `name` of `specifier`, imported from `from`, and hold
     * (`ImportSource`): the specifier when it is not relative, resolves from the app's directory to the file it
     * resolves to from `from`, and is not itself the path of a file in the app; the app-relative path of that file; and
     * that of the file declaring the export, when it declares it under the name imported.
     */
    private pinsOf(from: Source, specifier: string, name: string): ImportSource {
        const pins = new Set<string>()
        const resolvedFrom = (file: string) =>
            ts.resolveModuleName(specifier, file, this.resolution, ts.sys).resolvedModule?.resolvedFileName
        const resolved = resolvedFrom(from.fileName)
        // A specifier pin: resolving (from the app's directory as from the file, to one file), and not the path of a
        // file in the app, which is a path pin only, so a `paths` entry spelled like a path (`"src/*": ["./evil/*"]`)
        // cannot answer to the pin of the file it names. A relative or absolute specifier needs no test here: no pin can
        // be written to match one (`isPin`).
        if (
            resolved !== undefined &&
            resolvedFrom(path.join(this.appDir, 'package.json')) === resolved &&
            !isFile(path.join(this.appDir, specifier))
        ) {
            pins.add(specifier)
        }
        const inApp = (file: string): string | undefined => {
            const rel = path
                .relative(this.appReal, realpathOrUndefined(file) ?? file)
                .split(path.sep)
                .join('/')
            const segments = rel.split('/')
            return rel === '' || path.isAbsolute(rel) || segments[0] === '..' || segments.includes('node_modules')
                ? undefined
                : rel
        }
        // The declaring file answers only for the export the pin names: a barrel's `export { rows as corsHeaders }`
        // makes `corsHeaders` the barrel's, not the file that declares `rows`.
        const declaring = this.declaringBinding(from, specifier, name)
        const declared = declaring?.exported === name ? declaring.binding.src.fileName : undefined
        for (const file of [resolved, declared]) {
            const rel = file === undefined ? undefined : inApp(file)
            if (rel !== undefined) pins.add(rel)
        }
        return { specifier, resolves: resolved !== undefined, pins: [...pins] }
    }

    /**
     * Whether the export `name` of the module `specifier` names, imported from `from`, is a Server Action the scan
     * judges on its own (`scanServerActions`), so a page may hand it on by reference (safeinsights/sssb#221): followed
     * through re-exports to the module that declares it, as `isRenderable` follows a component, that module is a file
     * under the app's `src` (the tree the Server Action walk reads, not through a `node_modules`), and either its
     * prologue is `'use server'` (every export of it is an action) or the exported function's own body opens with
     * `'use server'`. A module that does not resolve, a re-export that cannot be followed or leads back to itself, and
     * anything else exported, are not one.
     */
    private isJudgedServerAction(from: Source, specifier: string, name: string): boolean {
        const binding = this.declaringBinding(from, specifier, name)?.binding
        if (binding === undefined) return false
        const real = realpathOrUndefined(binding.src.fileName)
        const srcDir = realpathOrUndefined(path.join(this.appDir, 'src'))
        if (real === undefined || srcDir === undefined || !real.startsWith(srcDir + path.sep)) return false
        if (real.split(path.sep).includes('node_modules')) return false
        if (hasUseServer(binding.src.sf, binding.src.sf.statements)) return true
        const decl = binding.decl
        const fn = ts.isFunctionDeclaration(decl)
            ? decl
            : ts.isVariableDeclaration(decl) && isConst(decl) && decl.initializer !== undefined
              ? unwrap(decl.initializer)
              : undefined
        return (
            fn !== undefined &&
            (ts.isFunctionDeclaration(fn) || isFunctionLiteral(fn)) &&
            fn.body !== undefined &&
            ts.isBlock(fn.body) &&
            hasUseServer(binding.src.sf, fn.body.statements)
        )
    }

    /**
     * Whether a page's default import of `specifier` is a static asset (a stylesheet's class names, an image's URL), told
     * by the file it names, never by its text alone: a relative specifier (`./`, `../`) or one a tsconfig `paths` entry
     * maps, with no `?` or `#` (a loader query) and an asset extension (STATIC_ASSET), whose literal target file exists
     * with an asset extension, and which TypeScript's resolution does not land on code (`./members.css` resolves to a
     * `members.css.ts` beside it) or a declaration, but the asset's own sibling `.d.css.ts` of `allowArbitraryExtensions`.
     * A bare specifier (a package, `baseUrl`, a package's self-reference or `imports`, a bundler alias) is never one: it
     * is counted as any default import is.
     */
    private isStaticAsset(from: Source, specifier: string): boolean {
        if (/[?#]/.test(specifier) || !STATIC_ASSET.test(specifier)) return false
        const literal = this.literalFiles(from, specifier)?.filter((file) => STATIC_ASSET.test(file) && isFile(file))
        if (literal === undefined || literal.length === 0) return false
        const resolved = ts.resolveModuleName(specifier, from.fileName, this.resolution, ts.sys).resolvedModule
        if (resolved === undefined) return true
        const landed = path.resolve(resolved.resolvedFileName)
        // The asset's own declaration: `members.d.css.ts` beside `members.css`.
        return literal.some((file) => {
            const ext = path.extname(file)
            return landed === path.join(path.dirname(file), `${path.basename(file, ext)}.d${ext}.ts`)
        })
    }

    /**
     * The files a relative specifier (`./`, `../`), or one a `paths` entry maps, names as written (no extension added),
     * or undefined for any other specifier.
     */
    private literalFiles(from: Source, specifier: string): string[] | undefined {
        if (/^\.{1,2}\//.test(specifier)) {
            return [path.resolve(path.dirname(from.fileName), specifier)]
        }
        const mapped = Object.entries(this.resolution.paths ?? {}).flatMap(([pattern, targets]) => {
            const star = pattern.indexOf('*')
            if (star < 0) return pattern === specifier ? targets : []
            const [head, tail] = [pattern.slice(0, star), pattern.slice(star + 1)]
            if (
                !specifier.startsWith(head) ||
                !specifier.endsWith(tail) ||
                specifier.length < head.length + tail.length
            ) {
                return []
            }
            const captured = specifier.slice(head.length, specifier.length - tail.length)
            // `String.replace`, as TypeScript's `paths` and Next's webpack do it (`substitutePathsStar`).
            return targets.flatMap((target) => substitutePathsStar(target, captured) ?? [])
        })
        return mapped.length === 0 ? undefined : mapped.map((target) => path.resolve(this.pathsBase, target))
    }

    handlers(file: string): Handler[] {
        const src = this.load(file)
        if (typeof src === 'string') return [{ verb: '*', refusal: src }]
        return this.judgedExports(src, new Set(), JUDGED_VERBS).map(([verb, binding]) => {
            const node = this.handlerOf(binding, new Set())
            return 'reason' in node ? { verb, refusal: node.reason } : { verb, facts: this.facts(node, false) }
        })
    }

    /**
     * A page's handlers: each export Next calls (PAGE_EXPORTS), through re-exports, analysed as a read with the page
     * allowances. None for a `'use client'` COMPONENT file, or for an export whose function is in one (re-exported from
     * it): a client component runs in the browser, and reaches data only through routes, which are judged. A metadata
     * route is judged whatever its prologue: it runs on the server.
     */
    pageHandlers(file: string): Handler[] {
        const src = this.load(file)
        if (typeof src === 'string') return [{ verb: '*', refusal: src }]
        // A metadata route runs on the server whatever its prologue says, so it is never skipped as a client file.
        const component = !METADATA_FILE.test(path.basename(file))
        if (component && hasDirective(src.sf, src.sf.statements, 'use client')) return []
        return this.judgedExports(src, new Set(), PAGE_EXPORTS).flatMap(([verb, binding]): Handler[] => {
            const node = this.handlerOf(binding, new Set())
            if ('reason' in node) return [{ verb, refusal: node.reason }]
            if (component && hasDirective(node.src.sf, node.src.sf.statements, 'use client')) return []
            return [{ verb, facts: this.facts(node, true) }]
        })
    }

    /** Every Server Action `file` declares, with its facts or why it could not be read. */
    actions(file: string): Array<{ name: string; handler: Handler }> {
        const src = this.load(file)
        if (typeof src === 'string') return [{ name: '*', handler: { verb: 'action', refusal: src } }]
        const out: Array<{ name: string; handler: Handler }> = []
        if (hasUseServer(src.sf, src.sf.statements)) {
            const { named, stars } = exportsOf(src)
            for (const [name, binding] of named) {
                const node = this.handlerOf(binding, new Set())
                out.push({
                    name,
                    handler:
                        'reason' in node
                            ? { verb: 'action', refusal: node.reason }
                            : { verb: 'action', facts: this.facts(node, false, true) },
                })
            }
            for (const specifier of stars) {
                const refusal = `\`export * from '${specifier}'\` in a 'use server' file is not followed; export each action by name`
                out.push({ name: '*', handler: { verb: 'action', refusal } })
            }
        }
        const visit = (node: ts.Node): void => {
            if (ts.isFunctionLike(node) && 'body' in node && node.body && ts.isBlock(node.body)) {
                if (hasUseServer(src.sf, node.body.statements)) {
                    const fn = node as ts.FunctionLikeDeclaration
                    const line = src.sf.getLineAndCharacterOfPosition(fn.getStart(src.sf)).line + 1
                    const label = fn.name && ts.isIdentifier(fn.name) ? fn.name.text : 'inline'
                    out.push({
                        name: `${label} (line ${line})`,
                        handler: { verb: 'action', facts: this.facts({ src, fn }, false, true) },
                    })
                }
            }
            ts.forEachChild(node, visit)
        }
        visit(src.sf)
        return out
    }

    private load(fileName: string): Source | string {
        const cached = this.sources.get(fileName)
        if (cached !== undefined) return cached
        const program = ts.createProgram({ rootNames: [fileName], options: ANALYSIS_OPTIONS })
        const sf = program.getSourceFile(fileName)
        let result: Source | string
        if (!sf) result = 'the file could not be read'
        else if (program.getSyntacticDiagnostics(sf).length > 0) {
            const [first] = program.getSyntacticDiagnostics(sf)
            result = `the file does not parse (${ts.flattenDiagnosticMessageText(first?.messageText, ' ')})`
        } else {
            const checker = program.getTypeChecker()
            // `export =` makes TypeScript call the file a module, but it compiles to `module.exports =`, and Next
            // serves the handlers on it: it is CommonJS for this purpose.
            const exportEquals = sf.statements.some((s) => ts.isExportAssignment(s) && s.isExportEquals)
            if (!ts.isExternalModule(sf) || exportEquals || usesCommonJsExports(sf, checker)) {
                result =
                    'the file is not an ES module, or uses `export =`, `module.exports` or `exports`, which the scan ' +
                    'does not read (route modules are ES modules)'
            } else result = { fileName, sf, checker, reassigned: reassignedSymbols(sf, checker) }
        }
        this.sources.set(fileName, result)
        return result
    }

    private resolve(from: Source, specifier: string): Source | string {
        const resolved = ts.resolveModuleName(specifier, from.fileName, this.resolution, ts.sys).resolvedModule
        if (!resolved) return `'${specifier}' does not resolve from ${from.fileName}`
        if (/\.d\.[cm]?ts$/.test(resolved.resolvedFileName)) {
            return `'${specifier}' resolves to a declaration file (${resolved.resolvedFileName}), which has no handler body to read`
        }
        // TypeScript and Next's bundler do not pick the same file from every layout: TypeScript prefers `impl.ts`
        // where the bundler may load `impl.js` beside it, skips `impl.mjs` for an extensionless specifier and reads
        // `impl/index.ts` instead, and follows a package.json's `types` where the bundler follows `main`. With more
        // than one candidate for the one module, the scan cannot know which file is served, so it reads none.
        const candidates = moduleCandidates(resolved.resolvedFileName)
        if (candidates.length > 1) {
            const names = candidates.map((file) => path.relative(path.dirname(from.fileName), file)).join(', ')
            return `'${specifier}' could load any of ${names}, and the scan cannot tell which Next serves`
        }
        const loaded = this.load(resolved.resolvedFileName)
        return typeof loaded === 'string' ? `'${specifier}' (${resolved.resolvedFileName}): ${loaded}` : loaded
    }

    /**
     * `[name, binding]` for every one of `names` the module exports (`JUDGED_VERBS`, or a page's PAGE_EXPORTS), through
     * `export *` as well. (`export *` never re-exports a `default`, as in JavaScript.)
     */
    private judgedExports(src: Source, seen: Set<string>, names: readonly string[]): Array<[string, Binding]> {
        const { named, stars } = exportsOf(src)
        const out = [...named].filter(([name]) => names.includes(name))
        if (seen.has(src.fileName)) return out
        seen.add(src.fileName)
        for (const specifier of stars) {
            const target = this.resolve(src, specifier)
            if (typeof target === 'string') {
                const reason = `\`export * from '${specifier}'\` cannot be followed (${target}), so which verbs it exports is unknown`
                out.push(['*', { kind: 'refused', reason }])
                continue
            }
            for (const [verb, binding] of this.judgedExports(target, seen, names)) {
                if (verb !== 'default' && !out.some(([known]) => known === verb)) out.push([verb, binding])
            }
        }
        return out
    }

    /** The binding a module exports under `name`, through `export *` as well (never for `default`, which it skips). */
    private exportNamed(src: Source, name: string, seen: Set<string>): Binding | undefined {
        const { named, stars } = exportsOf(src)
        const direct = named.get(name)
        if (direct) return direct
        if (name === 'default' || seen.has(src.fileName)) return undefined
        seen.add(src.fileName)
        for (const specifier of stars) {
            const target = this.resolve(src, specifier)
            if (typeof target === 'string') return { kind: 'refused', reason: target }
            const found = this.exportNamed(target, name, seen)
            if (found) return found
        }
        return undefined
    }

    private handlerOf(binding: Binding, seen: Set<unknown>): HandlerNode | Refusal {
        if (binding.kind === 'refused') return { reason: binding.reason }
        if (binding.kind === 'module') {
            const target = this.resolve(binding.src, binding.specifier)
            if (typeof target === 'string') return { reason: `the handler is re-exported from ${target}` }
            const key = `${target.fileName}\0${binding.name}`
            if (seen.has(key)) return { reason: `the re-export of \`${binding.name}\` leads back to itself` }
            seen.add(key)
            const next = this.exportNamed(target, binding.name, new Set())
            if (!next) return { reason: `'${binding.specifier}' has no export named \`${binding.name}\`` }
            return this.handlerOf(next, seen)
        }
        const { src, decl } = binding
        if (seen.has(decl)) return { reason: 'the handler is defined in terms of itself' }
        seen.add(decl)
        if (ts.isFunctionDeclaration(decl)) {
            if (!decl.body) return { reason: 'the handler is a declaration with no body' }
            if (isReassigned(src, decl)) {
                return {
                    reason: 'the handler is a function the file reassigns, so the declaration is not what Next calls',
                }
            }
            if (isRedeclared(decl)) {
                return {
                    reason:
                        'the handler is declared more than once in its scope, and the last declaration is the one that ' +
                        'runs; declare it once',
                }
            }
            return { src, fn: decl }
        }
        if (ts.isVariableDeclaration(decl)) {
            if (!isConst(decl)) {
                return {
                    reason:
                        'the handler is a `let` or `var`, which can be reassigned after the binding the scan reads; ' +
                        'declare it `const` or as a function',
                }
            }
            if (!decl.initializer) return { reason: 'the handler has no initializer' }
            return this.handlerFromExpression(src, decl.initializer, seen)
        }
        if (ts.isExportAssignment(decl) && !decl.isExportEquals)
            return this.handlerFromExpression(src, decl.expression, seen)
        return { reason: `the handler is a ${ts.SyntaxKind[decl.kind]}, not a function` }
    }

    private handlerFromExpression(src: Source, expression: ts.Expression, seen: Set<unknown>): HandlerNode | Refusal {
        const e = unwrap(expression)
        if (isFunctionLiteral(e)) return { src, fn: e }
        if (ts.isCallExpression(e)) return { src, call: e }
        if (ts.isIdentifier(e)) {
            const decl = declarationOf(src, e)
            if (!decl) return { reason: `\`${e.text}\` is not declared in this file` }
            return this.handlerOf(bindingOfDeclaration(src, decl), seen)
        }
        return {
            reason:
                `the handler is a ${ts.SyntaxKind[e.kind]}, which the scan cannot follow; export a function, ` +
                'or a call that wraps one',
        }
    }

    /**
     * The facts on one handler; `page` reads it with the page allowances (`outsideNamesOf`), and `action` says it is a
     * Server Action, whose parameters (and its wrapper's) are what the client sends.
     */
    private facts(node: HandlerNode, page: boolean, action = false): HandlerFacts {
        const kind = action ? 'action' : page ? 'page' : 'route'
        const reach = new Reach(
            node.src,
            this.authorizeModules,
            kind,
            'fn' in node ? node.fn : undefined,
            (src, specifier, spelled) => this.sameModule(src, specifier, spelled),
            (src, callee) => this.kitCallKey(src, callee),
        )
        if ('fn' in node) {
            reach.invoke(node.fn)
            const {
                names: outsideNames,
                sources,
                refusal: outsideRefusal,
            } = outsideNamesOf(
                node.src,
                node.fn,
                page
                    ? {
                          renderable: (specifier, name) => this.isRenderable(node.src, specifier, name),
                          asset: (specifier) => this.isStaticAsset(node.src, specifier),
                          serverAction: (specifier, name) => this.isJudgedServerAction(node.src, specifier, name),
                      }
                    : undefined,
            )
            // Each listed import's module, as the pins that can name it, so a reads-only gate holds a name to its module.
            const outsideSources =
                sources === null
                    ? null
                    : new Map(
                          [...sources].map(([name, specifiers]): [string, ImportSource[]] => [
                              name,
                              [...specifiers].map((specifier) => this.pinsOf(node.src, specifier, name)),
                          ]),
                      )
            return {
                reachesAuthorize: reach.authorize,
                actorRefusals: [...reach.actorRefusals],
                wrappedBy: null,
                calls: reach.calls,
                kitCalls: reach.kitCalls,
                opensWithSimulated404: opensWithSimulated404(node.src, node.fn),
                reachesCrossSiteGuard: this.opensWithGuard(node.src, node.fn),
                outsideNames,
                outsideSources,
                outsideRefusal,
                readsNothing: outsideNames?.size === 0,
            }
        }
        reach.wrapped(node.call)
        return {
            reachesAuthorize: reach.authorize,
            actorRefusals: [...reach.actorRefusals],
            wrappedBy: this.wrapperName(node.src, node.call.expression),
            calls: reach.calls,
            kitCalls: reach.kitCalls,
            opensWithSimulated404: false,
            // A wrapper's result (`export const POST = withX(…)`) is not a shape the guard rule reads: the request the
            // function it returns receives is out of sight, so such a mutation passes only as a machine route's.
            reachesCrossSiteGuard: false,
            // A wrapper is code the scan does not read, run on every request: what it reads is out of sight.
            outsideNames: null,
            outsideSources: null,
            outsideRefusal: 'the handler is a call to a wrapper, whose code runs on every request out of sight',
            readsNothing: false,
        }
    }

    /**
     * Whether a handler opens with the cross-site guard (`HandlerFacts.reachesCrossSiteGuard`). After a directive
     * prologue and an opening simulated-mode 404 (`opensWithSimulated404`), its FIRST statement is either the guard's
     * idiom on the handler's own first parameter (`guardIdiomAt`), or `return withPortErrors(request, …)` (optionally
     * `return await …`) whose first argument is that parameter, whose other arguments are function literals or names,
     * and whose callee is an imported guard wrapper that itself opens with the idiom on its first parameter
     * (`wrapperGuards`). An arrow function whose body is the wrapper's call counts as returning it. Anything before it
     * (a mutation, a body read, a branch that returns early, an `else` on the 404, a parameter default), a request
     * built anew, a dropped or merely logged refusal, fails: what passes is the one shape that refuses before anything
     * runs.
     */
    private opensWithGuard(src: Source, fn: ts.FunctionLikeDeclaration): boolean {
        const request = firstParameter(fn)
        if (!request || !fn.body || !fn.parameters.every(runsNothing)) return false
        if (!ts.isBlock(fn.body)) return this.isGuardedReturn(src, fn.body, request)
        const statements = withoutPrologue(fn.body.statements)
        // The 404 is skipped only bare: an `else` on it would run, in simulated mode, before the guard.
        const opener = statements[0]
        const at = opensWithSimulated404(src, fn) && opener && ts.isIfStatement(opener) && !opener.elseStatement ? 1 : 0
        const first = statements[at]
        if (first === undefined) return false
        if (guardIdiomAt(src, statements, at, request, this.crossSite.guard)) return true
        // The form-accepting guard, only after the 404 that makes the handler nothing in a real build (`at` is 1 only
        // when the handler opens with it): a simulated-only stand-in for something a browser posts a form to.
        const form = this.crossSite.simulatedFormGuard
        if (at === 1 && form !== undefined && guardIdiomAt(src, statements, at, request, form, isSiblingsOption)) {
            return true
        }
        return (
            ts.isReturnStatement(first) &&
            first.expression !== undefined &&
            this.isGuardedReturn(src, first.expression, request)
        )
    }

    /** Whether `returned` is a guard wrapper's call (under an optional `await`) on `request`, the wrapper opening with the guard. */
    private isGuardedReturn(src: Source, returned: ts.Expression, request: ts.ParameterDeclaration): boolean {
        let e = unwrap(returned)
        if (ts.isAwaitExpression(e)) e = unwrap(e.expression)
        if (!ts.isCallExpression(e)) return false
        if (!this.crossSite.wrappers.includes(gateName(src, e.expression) ?? '')) return false
        const [argument, ...rest] = e.arguments
        // Every argument is evaluated before the wrapper runs, so the others may be only what runs nothing when
        // evaluated: a function literal (it runs later, inside the wrapper, after the guard) or a name.
        const inert = rest.every((a) => {
            const u = unwrap(a)
            return isFunctionLiteral(u) || ts.isIdentifier(u)
        })
        return (
            argument !== undefined &&
            inert &&
            isParameterReference(src, argument, request) &&
            this.wrapperGuards(src, e.expression)
        )
    }

    /**
     * Whether the guard wrapper `callee` names (an imported function, or a member of a namespace import) is declared,
     * through the imports and re-exports the scan follows for a handler, as a function that opens with the guard's idiom
     * on its own first parameter (`guardIdiomAt`): the guard refuses before the wrapper runs anything it was handed.
     */
    private wrapperGuards(src: Source, callee: ts.Expression): boolean {
        const e = unwrap(callee)
        let binding: Binding | undefined
        if (ts.isIdentifier(e)) {
            const decl = declarationOf(src, e)
            binding = decl && valueImportOf(decl) ? bindingOfDeclaration(src, decl) : undefined
        } else if (ts.isPropertyAccessExpression(e) && ts.isIdentifier(e.expression) && ts.isIdentifier(e.name)) {
            const imported = valueImportOf(declarationOf(src, e.expression))
            if (imported?.kind === 'namespace') {
                binding = { kind: 'module', src, specifier: imported.module, name: e.name.text }
            }
        }
        if (binding === undefined) return false
        const target = this.handlerOf(binding, new Set())
        if (!('fn' in target)) return false
        const known = this.guardingWrappers.get(target.fn)
        if (known !== undefined) return known
        const request = firstParameter(target.fn)
        const body = target.fn.body
        const guards =
            request !== undefined &&
            target.fn.parameters.every(runsNothing) &&
            body !== undefined &&
            ts.isBlock(body) &&
            guardIdiomAt(target.src, withoutPrologue(body.statements), 0, request, this.crossSite.guard)
        this.guardingWrappers.set(target.fn, guards)
        return guards
    }
}

/** A function's first parameter, when it is a plain identifier with no default (a default runs code before the guard). */
function firstParameter(fn: ts.FunctionLikeDeclaration): ts.ParameterDeclaration | undefined {
    const [first] = fn.parameters
    return first && ts.isIdentifier(first.name) && !first.initializer && !first.dotDotDotToken ? first : undefined
}

/** `statements` past a directive prologue (`'use strict'`), which runs nothing. */
function withoutPrologue(statements: ts.NodeArray<ts.Statement>): readonly ts.Statement[] {
    const first = statements.findIndex((s) => !(ts.isExpressionStatement(s) && ts.isStringLiteral(s.expression)))
    return first < 0 ? [] : statements.slice(first)
}

/** Whether `e` is a reference to the parameter `request` itself. */
function isParameterReference(src: Source, e: ts.Expression, request: ts.ParameterDeclaration): boolean {
    const id = unwrap(e)
    return ts.isIdentifier(id) && declarationOf(src, id) === request
}

/** `refused`, `refused !== null` or `refused != null`: the tests that let a refusal through to the `return`. */
function isRefusalTest(condition: ts.Expression, names: (e: ts.Expression) => boolean): boolean {
    const e = unwrap(condition)
    if (names(e)) return true
    if (!ts.isBinaryExpression(e)) return false
    const op = e.operatorToken.kind
    if (op !== ts.SyntaxKind.ExclamationEqualsEqualsToken && op !== ts.SyntaxKind.ExclamationEqualsToken) return false
    return names(e.left) && unwrap(e.right).kind === ts.SyntaxKind.NullKeyword
}

/**
 * Whether `statements[at]` and the statement after it are the guard's idiom on `request`, the shape the app guide and
 * SSSB's starter write:
 *
 *     const refused = refuseCrossSite(request)
 *     if (refused) return refused
 *
 * A `const` holding the guard's answer for `request` itself (no other Request), then an `if` on that name, with no
 * `else`, whose branch is `return <that name>` alone (or in a block). A refusal that is logged, thrown and caught,
 * awaited as a statement or dropped is not the idiom.
 */
function guardIdiomAt(
    src: Source,
    statements: readonly ts.Statement[],
    at: number,
    request: ts.ParameterDeclaration,
    guard: string,
    option?: (e: ts.Expression) => boolean,
): boolean {
    const declared = statements[at]
    const check = statements[at + 1]
    if (!declared || !check || !ts.isVariableStatement(declared) || !ts.isIfStatement(check)) return false
    if (!(declared.declarationList.flags & ts.NodeFlags.Const)) return false
    const [decl, ...more] = declared.declarationList.declarations
    if (!decl || more.length > 0 || !ts.isIdentifier(decl.name) || !decl.initializer) return false
    const call = unwrap(decl.initializer)
    if (!ts.isCallExpression(call) || gateName(src, call.expression) !== guard) return false
    const [argument, ...extra] = call.arguments
    if (argument === undefined || !isParameterReference(src, argument, request)) return false
    // A second argument only where the guard takes one (`option`), and only one it accepts.
    const [second, ...rest] = extra
    if (rest.length > 0 || (second !== undefined && !(option !== undefined && option(second)))) return false
    const names = (e: ts.Expression) => {
        const id = unwrap(e)
        return ts.isIdentifier(id) && declarationOf(src, id) === decl
    }
    if (check.elseStatement || !isRefusalTest(check.expression, names)) return false
    let branch = check.thenStatement
    if (ts.isBlock(branch)) {
        if (branch.statements.length !== 1) return false
        branch = branch.statements[0]!
    }
    return ts.isReturnStatement(branch) && branch.expression !== undefined && names(branch.expression)
}

/**
 * The form guard's one option the check accepts (`refuseCrossSiteAcceptingForms(request, { siblingsOf: 'app.localhost' })`,
 * @sssb/kit/server-lib/cross-site): an object literal with that property alone, its value a string literal or a template
 * with no substitution (through parentheses or a type assertion, which change no value) that is a parent domain the
 * guard accepts (`parentDomainProblem`, the guard's own check on the same text). Not a name, a template with
 * substitutions, a spread or a value from the request: the parent is the route's own, read here.
 */
function isSiblingsOption(e: ts.Expression): boolean {
    const options = unwrap(e)
    if (!ts.isObjectLiteralExpression(options) || options.properties.length !== 1) return false
    const [property] = options.properties
    if (property === undefined || !ts.isPropertyAssignment(property)) return false
    const key = property.name
    if (!(ts.isIdentifier(key) || ts.isStringLiteral(key)) || key.text !== 'siblingsOf') return false
    const value = unwrap(property.initializer)
    if (!ts.isStringLiteral(value) && !ts.isNoSubstitutionTemplateLiteral(value)) return false
    return parentDomainProblem(value.text) === null
}

/**
 * Where a failure at one point of the walk goes: whether a throw there, or a rejection of the promise the current
 * function returns, reaches the handler's outcome (what Next awaits). A handler's own body reaches it both ways.
 */
interface Outcome {
    /** A throw here reaches the handler's outcome. In an async function, that is a rejection of its promise. */
    thrown: boolean
    /** A promise the current function returns reaches the handler's outcome, so a rejection of it does. */
    returned: boolean
    /**
     * Code here runs when the handler does (as far as the scan can tell), whether or not its failure reaches the
     * outcome. A gate's call counts where this holds: a `calls` gate says what the route's mutation IS, so what
     * matters is that it runs, not where its failure goes. False in a function never invoked, or run later by
     * something that is not the handler (a same-file callee not followed, a lazy iterator, a timer, a listener, a
     * `.catch` handler).
     */
    runs: boolean
}

const HANDLER_OUTCOME: Outcome = { thrown: true, returned: true, runs: true }
/** Never runs on the handler's path. */
const NEVER: Outcome = { thrown: false, returned: false, runs: false }
/** Runs, but its failure does not reach the handler's outcome (the outcome `outer` carries over its `runs`). */
const dropped = (outer: Outcome): Outcome => ({ thrown: false, returned: false, runs: outer.runs })

/** Walks one handler's path, collecting the calls on it. One instance per handler, never shared. */
class Reach {
    readonly calls = new Set<string>()
    /** The kit's functions called on the path, by `kitCalleeKey` (`RootScanner.kitCallKey`). */
    readonly kitCalls = new Set<string>()
    authorize = false
    /** Each `authorize` call on the path that did not count for its actor, with why (`actorRefusal`). */
    readonly actorRefusals = new Set<string>()
    /**
     * Each function walked, per outcome (and parameter bindings) it was walked under: a cycle stops, a second path that
     * reaches does not.
     */
    private readonly invoked = new Map<ts.Node, Set<string>>()
    /** The functions a wrapper the handler IS is handed (`export const POST = withX(fn)`): their parameters are its. */
    private readonly wrapperHanded = new Set<ts.Node>()
    /**
     * Those of them SSSB's `withServiceCaller` is handed that nothing else can call (`onlyServiceHanded`): its
     * parameter's `actor` is the machine it verified.
     */
    private readonly serviceHanded = new Set<ts.Node>()
    /** Whether the file calls the global `eval` directly (`hasDirectEval`), once read. */
    private directEval: boolean | undefined
    /**
     * A parameter of a function of this file the walk is in, called directly: undefined when the call handed it an
     * actor the handler resolved, else why not (`actorRefusal`). Set for the call's walk, then restored.
     */
    private readonly bound = new Map<ts.ParameterDeclaration, string | undefined>()
    /** How deep `actorRefusal` is, and how many steps the actor being judged has taken (ACTOR_DEPTH, ACTOR_STEPS). */
    private depth = 0
    private steps = 0
    /** How deep `clientInput` is (ACTOR_DEPTH). */
    private inputDepth = 0
    /** Functions of this file whose `return`s are being judged as an actor (`resolverRefusal`): their locals are in scope. */
    private readonly resolving = new Set<ts.Node>()
    /**
     * Set while an org is judged (`orgRefusal`): `clientInput` then reads a call to a function of this file by what the
     * call hands it (`localCallInput`), rather than taking every parameter of the function for input.
     */
    private followLocalCalls = false
    /** How many calls and callbacks the org being judged has been read through (ACTOR_STEPS). */
    private orgSteps = 0

    private readonly src: Source
    private readonly authorizeModules: readonly string[]
    /**
     * Whether an import's specifier, written in `src`, is the spelled module (`RootScanner.sameModule`): by spelling,
     * or as the kit's own relative import of it. Default: by spelling alone.
     */
    private readonly sameModule: (src: Source, specifier: string, spelled: string) => boolean
    /** The kit function a callee calls, by its key (`RootScanner.kitCallKey`). Default: none. */
    private readonly kitCallKey: (src: Source, callee: ts.Expression) => string | undefined
    /** What the handler is: a route's (its wrapper's parameters are the wrapper's), a page's, or a Server Action. */
    private readonly kind: 'route' | 'page' | 'action'
    /** The function Next calls with the request, the page's props or the client's arguments, when the handler is one. */
    private readonly entry: ts.FunctionLikeDeclaration | undefined

    constructor(
        src: Source,
        authorizeModules: readonly string[],
        kind: 'route' | 'page' | 'action' = 'route',
        entry?: ts.FunctionLikeDeclaration,
        sameModule: (src: Source, specifier: string, spelled: string) => boolean = (_, specifier, spelled) =>
            specifier === spelled,
        kitCallKey: (src: Source, callee: ts.Expression) => string | undefined = () => undefined,
    ) {
        this.src = src
        this.authorizeModules = authorizeModules
        this.kind = kind
        this.entry = entry
        this.sameModule = sameModule
        this.kitCallKey = kitCallKey
    }

    /** Whether `specifier`, imported by this handler's file, is one of the authorize modules (`sameModule`). */
    private isAuthorizeModule(specifier: string): boolean {
        return this.authorizeModules.some((spelled) => this.sameModule(this.src, specifier, spelled))
    }

    /** Walks `fn`'s body, where `outcome` says what reaches the handler's outcome from inside it. */
    invoke(fn: ts.FunctionLikeDeclaration, outcome: Outcome = HANDLER_OUTCOME): void {
        // The parameter bindings in force are part of the key: a function of this file called once with the caller and
        // once with something else is walked under each, and so is what it calls.
        const bindings = [...this.bound].map(([p, why]) => `${p.pos}:${why === undefined ? 1 : 0}`).join(',')
        const key = `${outcome.thrown}/${outcome.returned}/${outcome.runs}/${bindings}`
        const seen = this.invoked.get(fn) ?? new Set<string>()
        // A function is walked under at most MAX_WALKS outcomes and bindings: past that, a call into it counts for
        // nothing (fails closed), so helpers that hand each other their parameters swapped cannot walk 2^depth times.
        if (seen.has(key) || seen.size >= MAX_WALKS) return
        seen.add(key)
        this.invoked.set(fn, seen)
        // Calling a generator runs none of its body; it only makes an iterator.
        if (fn.asteriskToken) return
        // Parameter defaults are not visited: one runs only when its argument is missing, which for a handler
        // depends on what Next passes, and for a helper on the caller. Not counting them fails closed.
        if (!fn.body) return
        if (ts.isBlock(fn.body)) this.statements(fn.body.statements, outcome)
        else this.visit(fn.body, outcome)
    }

    /**
     * A handler that is a call's result. The call and its non-function arguments ran when the module loaded;
     * per request, only the functions handed to it run (a nested wrapper's, too: `withA(withB(fn))`). The wrapper
     * is what Next calls, and is trusted to carry their failure to Next (see the header). A wrapper declared in
     * this file is not: the scan can read it, but does not follow a function through its parameter, so what it
     * is handed counts for nothing, and so does what a wrapper inside it is handed. SSSB's `withServiceCaller` runs only its
     * first argument; the second is SSSB's options (`verifyServiceCaller`'s), so nothing there counts, a function or a
     * call included (safeinsights/sssb#735).
     */
    wrapped(call: ts.CallExpression, outcome: Outcome = HANDLER_OUTCOME): void {
        const own = this.isSameFile(call.expression) ? NEVER : outcome
        const service = isKitServiceCaller(this.src, call.expression, this.sameModule)
        const handedTo = (fn: ts.FunctionLikeDeclaration, written: ts.Expression): void => {
            this.wrapperHanded.add(fn)
            if (service && this.onlyServiceHanded(fn, written)) this.serviceHanded.add(fn)
            this.invoke(fn, own)
        }
        for (const argument of service ? call.arguments.slice(0, 1) : call.arguments) {
            const a = unwrap(argument)
            if (isFunctionLiteral(a)) handedTo(a, a)
            else if (ts.isCallExpression(a)) this.wrapped(a, own)
            else {
                const local = this.localFunction(a)
                if (local) handedTo(local, a)
            }
        }
    }

    /**
     * Whether the function `fn`, written as `written`, the first argument of SSSB's `withServiceCaller`, can be called by
     * nothing else (safeinsights/sssb#942): only then is its `actor` the one the kit's wrapper verified. Refused:
     * - a file with a direct `eval`, which can reach any name unseen;
     * - a named function expression whose body names itself, which can call itself with a context of its own;
     * - a function named there that is exported (an export keyword, `export { … }`, `export default`), which any
     *   module, the route's own by a self-import included, can call;
     * - a function named there with any other reference in the file (in an expression: a type is erased) than the
     *   first argument of a call to SSSB's `withServiceCaller`, through parentheses, a type assertion, `satisfies` or
     *   `!`: an alias, an
     *   object, an array, `.bind`, a ternary, a spread, a wrapper of the app's own or a function of the file.
     * A function literal written in place has no other reference.
     */
    private onlyServiceHanded(fn: ts.FunctionLikeDeclaration, written: ts.Expression): boolean {
        if (this.hasDirectEval()) return false
        if (ts.isFunctionExpression(fn) && fn.name !== undefined && fn.body !== undefined) {
            const self = this.src.checker.getSymbolAtLocation(fn.name)
            if (self === undefined || this.referenced(fn.body, self, () => false)) return false
        }
        if (isFunctionLiteral(written)) return true
        if (!ts.isIdentifier(written)) return false
        const symbol = this.src.checker.getSymbolAtLocation(written)
        if (symbol === undefined) return false
        const exported = (symbol.declarations ?? []).some(
            (d) => (ts.getCombinedModifierFlags(d) & (ts.ModifierFlags.Export | ts.ModifierFlags.Default)) !== 0,
        )
        if (exported) return false
        return !this.referenced(this.src.sf, symbol, (node) => this.isServiceCallerArgument(node))
    }

    /**
     * Whether an expression under `root` refers to `symbol` other than where `allowed` says (a declaration's own name
     * never counts, nor a type, which is erased), or an export specifier names it.
     */
    private referenced(root: ts.Node, symbol: ts.Symbol, allowed: (node: ts.Identifier) => boolean): boolean {
        const checker = this.src.checker
        const declared = new Set<ts.Node>((symbol.declarations ?? []).map((d) => ts.getNameOfDeclaration(d) ?? d))
        let found = false
        const visit = (node: ts.Node): void => {
            if (found || ts.isTypeNode(node)) return
            if (ts.isExportSpecifier(node) && checker.getExportSpecifierLocalTargetSymbol(node) === symbol) {
                found = true
                return
            }
            if (ts.isIdentifier(node) && !declared.has(node) && !ts.isPartOfTypeNode(node)) {
                const parent = node.parent
                const refers = ts.isShorthandPropertyAssignment(parent)
                    ? checker.getShorthandAssignmentValueSymbol(parent) === symbol
                    : checker.getSymbolAtLocation(node) === symbol
                if (refers && !allowed(node)) {
                    found = true
                    return
                }
            }
            ts.forEachChild(node, visit)
        }
        visit(root)
        return found
    }

    /** Whether the file calls the global `eval` directly, which reads the file's bindings by a name in a string. */
    private hasDirectEval(): boolean {
        if (this.directEval === undefined) {
            let found = false
            const visit = (node: ts.Node): void => {
                if (found) return
                if (
                    ts.isCallExpression(node) &&
                    ts.isIdentifier(unwrap(node.expression)) &&
                    (unwrap(node.expression) as ts.Identifier).text === 'eval' &&
                    // The global's (declared in TypeScript's lib), not a binding of this file's named `eval`.
                    declarationOf(this.src, unwrap(node.expression) as ts.Identifier)?.getSourceFile() !== this.src.sf
                ) {
                    found = true
                    return
                }
                ts.forEachChild(node, visit)
            }
            visit(this.src.sf)
            this.directEval = found
        }
        return this.directEval
    }

    /**
     * Whether `node`, through parentheses, a type assertion, `satisfies` or `!`, is the first argument of SSSB's
     * `withServiceCaller`.
     */
    private isServiceCallerArgument(node: ts.Node): boolean {
        let at: ts.Node = node
        while (
            ts.isParenthesizedExpression(at.parent) ||
            ts.isAsExpression(at.parent) ||
            ts.isSatisfiesExpression(at.parent) ||
            ts.isNonNullExpression(at.parent) ||
            ts.isTypeAssertionExpression(at.parent)
        ) {
            at = at.parent
        }
        const call = at.parent
        return (
            ts.isCallExpression(call) &&
            call.arguments[0] === at &&
            isKitServiceCaller(this.src, call.expression, this.sameModule)
        )
    }

    /**
     * A callee whose code is in this file, which the scan could read but does not follow through a parameter, so it
     * is never trusted the way an imported wrapper is. Its head (through `o.run`, `o['run']`, `new C`, `mk()`,
     * `await`, either arm of a ternary, either side of `&&`, `||`, `??` or a comma) is a function, class or object
     * literal, an array literal holding one, or a name declared here as a function or class, as a variable or
     * destructured name whose initializer is any of those, or as anything the file assigns to. A parameter, an
     * import, a global, and a local holding anything else (`const client = await connect()`) are not: their code
     * is out of the scan's sight either way.
     */
    private isSameFile(callee: ts.Expression, seen: Set<ts.Node> = new Set()): boolean {
        let e = unwrap(callee)
        while (ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e)) e = unwrap(e.expression)
        if (isFunctionLiteral(e) || ts.isClassExpression(e) || ts.isObjectLiteralExpression(e)) return true
        if (ts.isArrayLiteralExpression(e)) {
            return e.elements.some((element) => !ts.isOmittedExpression(element) && this.isSameFile(element, seen))
        }
        if (ts.isCallExpression(e) || ts.isNewExpression(e) || ts.isAwaitExpression(e) || ts.isSpreadElement(e)) {
            return this.isSameFile(e.expression, seen)
        }
        if (ts.isConditionalExpression(e))
            return this.isSameFile(e.whenTrue, seen) || this.isSameFile(e.whenFalse, seen)
        if (ts.isBinaryExpression(e)) return this.isSameFile(e.left, seen) || this.isSameFile(e.right, seen)
        if (!ts.isIdentifier(e)) return false
        const symbol = this.src.checker.getSymbolAtLocation(e)
        if (symbol !== undefined && this.src.reassigned.has(symbol)) return true
        const decl = declarationOf(this.src, e)
        if (decl === undefined) return false
        if (ts.isFunctionDeclaration(decl) || ts.isClassDeclaration(decl)) return true
        const variable = variableOf(decl)
        if (variable?.initializer === undefined) return false
        // A name defined in terms of itself (`const a = b(); const b = a()`) fails closed.
        if (seen.has(variable)) return true
        seen.add(variable)
        return this.isSameFile(variable.initializer, seen)
    }

    /**
     * Whether a method's receiver is an object whose code is in this file (an object or class literal, a `new` of a
     * same-file class, a class, or a variable or destructured name holding one), so that its `forEach` is its own
     * and not an array's. A call's or an `await`'s result is taken for data, as an array is.
     */
    private isSameFileObject(receiver: ts.Expression, seen: Set<ts.Node> = new Set()): boolean {
        let e = unwrap(receiver)
        while (ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e)) e = unwrap(e.expression)
        if (ts.isObjectLiteralExpression(e) || ts.isClassExpression(e)) return true
        if (ts.isNewExpression(e)) return this.isSameFile(e.expression)
        if (ts.isConditionalExpression(e)) {
            return this.isSameFileObject(e.whenTrue, seen) || this.isSameFileObject(e.whenFalse, seen)
        }
        if (ts.isBinaryExpression(e)) return this.isSameFileObject(e.left, seen) || this.isSameFileObject(e.right, seen)
        if (!ts.isIdentifier(e)) return false
        const decl = declarationOf(this.src, e)
        if (decl === undefined) return false
        if (ts.isClassDeclaration(decl)) return true
        const variable = variableOf(decl)
        if (variable?.initializer === undefined || seen.has(variable)) return false
        seen.add(variable)
        return this.isSameFileObject(variable.initializer, seen)
    }

    /**
     * `xs.forEach`, `xs['map']` and the like, by name, whatever the receiver: an array iteration method, unless the
     * receiver is an object whose code is in this file, whose `forEach` is its own (and, being same-file, is not
     * followed through its parameter at all). `imported` is a receiver whose head is an import (`parse(req).ids`,
     * `R`), where the same name may be a library's, deferred or lazy: an async callback is dropped either way, and a
     * sync one is trusted only as far as an imported callee is. `lazy` is a `map`, `filter` or `flatMap` on a
     * receiver that is visibly an iterator (`xs.values()`, `.keys()`, `.entries()`, `Iterator.from(…)`), which runs
     * nothing until something consumes it. `Array.from(xs, fn)` maps like an eager method.
     */
    private iterationMethod(callee: ts.Expression): { name: string; lazy: boolean; imported: boolean } | undefined {
        if (isGlobalMember(this.src, callee, 'Array', 'from')) return { name: 'from', lazy: false, imported: false }
        const name = memberName(callee)
        if (name === undefined || !ARRAY_ITERATION.has(name)) return undefined
        const receiver = unwrap((callee as ts.PropertyAccessExpression | ts.ElementAccessExpression).expression)
        let head = receiver
        for (;;) {
            if (ts.isPropertyAccessExpression(head) || ts.isElementAccessExpression(head))
                head = unwrap(head.expression)
            else if (ts.isCallExpression(head)) head = unwrap(head.expression)
            else break
        }
        const imported = ts.isIdentifier(head) && valueImportOf(declarationOf(this.src, head)) !== undefined
        if (this.isSameFileObject(receiver)) return undefined
        return { name, lazy: !EAGER_ITERATION.has(name) && isIterator(this.src, receiver), imported }
    }

    private visit(node: ts.Node, outcome: Outcome): void {
        // A function or class body runs only when called; a type never runs.
        if (ts.isFunctionLike(node) || ts.isClassLike(node) || ts.isTypeNode(node)) return
        if (ts.isCallExpression(node) || ts.isNewExpression(node)) return this.call(node, outcome)
        // The initializer runs; a default inside a destructuring pattern runs only when the value is missing.
        if (ts.isVariableDeclaration(node)) return node.initializer && this.visit(node.initializer, outcome)
        // A condition always runs; only the branch it rules out is dead.
        if (ts.isConditionalExpression(node)) {
            const condition = constantTruth(this.src, node.condition)
            this.visit(node.condition, outcome)
            if (condition !== false) this.visit(node.whenTrue, outcome)
            if (condition !== true) this.visit(node.whenFalse, outcome)
            return
        }
        if (ts.isBinaryExpression(node) && isShortCircuit(node.operatorToken.kind)) {
            this.visit(node.left, outcome)
            if (!rightIsDead(this.src, node)) this.visit(node.right, outcome)
            return
        }
        ts.forEachChild(node, (child) => this.visit(child, outcome))
    }

    private call(node: ts.CallExpression | ts.NewExpression, outcome: Outcome): void {
        // `hook?.(…)`, `x?.y(…)` on a receiver a constant makes null or undefined: the chain stops there, and neither
        // the call nor its arguments run.
        if (shortCircuitsOnConstant(this.src, node)) return
        const callee = unwrap(node.expression)
        // A gate's call counts wherever it RUNS on the handler's path, whatever a `try` around it does with its
        // failure; one in a function that never runs (a same-file no-op, a lazy iterator, a timer, a `.catch`
        // handler) does not.
        const name = gateName(this.src, callee)
        if (name && outcome.runs) this.calls.add(name)
        const kitCall = outcome.runs ? this.kitCallKey(this.src, callee) : undefined
        if (kitCall !== undefined) this.kitCalls.add(kitCall)
        // `authorize` throws synchronously, so its denial reaches the outcome wherever a throw here does. It counts only
        // with an actor the handler resolved for this request (the header's "WHOSE ACTOR").
        if (outcome.thrown && this.isAuthorize(callee)) {
            const refusal = this.authorizeRefusal(node)
            if (refusal === undefined) this.authorize = true
            else this.actorRefusals.add(refusal)
        }
        // The promise this call returns reaches the outcome only when it is awaited or returned on the spot.
        const settled = settledBy(node)
        const result = settled === 'await' ? outcome.thrown : settled === 'return' ? outcome.returned : false
        // A function handed to an imported callee may run synchronously inside it (a tracing span, an
        // AsyncLocalStorage.run), so its denial may come out as a throw from the call rather than as a rejection of
        // what the call returns. A returned call carries it only where a throw at the call also reaches the outcome:
        // not inside a `try` whose `catch` swallows, where `return wrap(() => authorize(…))` passed before.
        // An async function literal cannot throw synchronously out of the call (its denial rejects its promise), so the
        // condition applies only to a sync one.
        const handedResult = (fn: ts.FunctionLikeDeclaration): boolean =>
            settled === 'return' && !isAsync(fn) ? result && outcome.thrown : result
        // Called directly, a sync function throws into this point; an async one only rejects its promise.
        const direct = (fn: ts.FunctionLikeDeclaration): Outcome =>
            isAsync(fn)
                ? { thrown: result, returned: result, runs: outcome.runs }
                : { thrown: outcome.thrown, returned: result, runs: outcome.runs }
        if (isFunctionLiteral(callee))
            this.withBindings(callee, node.arguments, () => this.invoke(callee, direct(callee)))
        else {
            this.visit(callee, outcome)
            const local = this.localFunction(callee)
            if (local) this.withBindings(local, node.arguments, () => this.invoke(local, direct(local)))
        }
        // A function handed to a call is assumed to be invoked, and its failure to come out of the call's own result:
        // the callee is not read, and may run it now or later (`.then`, a timer, an async wrapper). Two exceptions.
        // An array's iteration method drops an async function's promise, awaited or not, and runs a sync one in
        // place, so it throws through the call; a lazy one on an iterator runs nothing. A callee whose code is in
        // this file is not followed through its parameter, so what it is handed counts for nothing.
        const method = this.iterationMethod(callee)
        const allOf = method?.name === 'map' && !method.lazy ? promiseAllOf(this.src, node) : undefined
        const handed = (fn: ts.FunctionLikeDeclaration, index: number): Outcome => {
            if (method !== undefined) {
                // Only the callback is called: argument 0 (Array.from's mapper is argument 1). Another function
                // argument is a `thisArg`, which is never invoked.
                if (index !== (method.name === 'from' ? 1 : 0)) return NEVER
                if (method.lazy) return NEVER
                // `await Promise.all(xs.map(cb))`: the array map returns is what Promise.all settles, and it rejects
                // with the first rejection, so what each callback RETURNS reaches the Promise.all call's own result:
                // an async callback's promise, or the promise a sync one returns (`xs.map((x) => db.withTenant(…))`).
                // A sync callback's throw still goes up through map. Only Promise.all: allSettled never rejects, and
                // any and race settle on another promise's outcome.
                if (allOf !== undefined) {
                    const settledAll = settledBy(allOf)
                    const reaches =
                        settledAll === 'await' ? outcome.thrown : settledAll === 'return' && outcome.returned
                    if (isAsync(fn)) return { thrown: reaches, returned: reaches, runs: outcome.runs }
                    return { thrown: outcome.thrown, returned: reaches, runs: outcome.runs }
                }
                if (isAsync(fn)) return dropped(outcome)
                // A sync callback runs in place on an array. On a receiver whose head is an import, the same name may
                // be a library's (a curried `R.forEach`, a query builder's `map`) that runs it later or not at all,
                // so it is trusted no further than any imported callee: only when the call's result is settled.
                if (method.imported && !handedResult(fn)) return dropped(outcome)
                return { thrown: outcome.thrown, returned: false, runs: outcome.runs }
            }
            // `.then(onFulfilled, onRejected)`: the second runs only on a rejection, as a `.catch` handler does.
            if (index === 1 && memberName(callee) === 'then') return NEVER
            if (this.isSameFile(callee) || neverCarriesFailure(this.src, callee)) return NEVER
            return handedResult(fn) ? { ...HANDLER_OUTCOME, runs: outcome.runs } : dropped(outcome)
        }
        node.arguments?.forEach((argument, index) => {
            const a = unwrap(argument)
            if (isFunctionLiteral(a)) this.invoke(a, handed(a, index))
            else {
                this.visit(a, outcome)
                const local = this.localFunction(a)
                // Handed on, not called here: whatever calls it hands its parameters what it likes.
                if (local) this.withBindings(local, 'handed', () => this.invoke(local, handed(local, index)))
            }
        })
    }

    private localFunction(e: ts.Expression): ts.FunctionLikeDeclaration | undefined {
        if (!ts.isIdentifier(e)) return undefined
        const decl = declarationOf(this.src, e)
        if (!decl) return undefined
        if (ts.isFunctionDeclaration(decl)) {
            return decl.body && !isReassigned(this.src, decl) && !isRedeclared(decl) ? decl : undefined
        }
        if (ts.isVariableDeclaration(decl) && isConst(decl) && decl.initializer) {
            const init = unwrap(decl.initializer)
            if (isFunctionLiteral(init)) return init
        }
        return undefined
    }

    private isAuthorize(callee: ts.Expression): boolean {
        if (ts.isIdentifier(callee)) {
            const imported = valueImportOf(declarationOf(this.src, callee))
            return (
                imported?.kind === 'named' && imported.name === 'authorize' && this.isAuthorizeModule(imported.module)
            )
        }
        if (
            ts.isPropertyAccessExpression(callee) &&
            callee.name.text === 'authorize' &&
            ts.isIdentifier(callee.expression)
        ) {
            const imported = valueImportOf(declarationOf(this.src, callee.expression))
            return imported?.kind === 'namespace' && this.isAuthorizeModule(imported.module)
        }
        return false
    }

    /**
     * Runs `walk` with `fn`'s parameters bound to what `args` hands each (a direct call of a function of this file):
     * undefined for one handed an actor the handler resolved, else why not. A rest parameter, one after a spread
     * argument, and one handed nothing (its default is not followed) are not, and nor is any of a function `'handed'`
     * to another call rather than called (`xs.forEach(check)`).
     */
    private withBindings(
        fn: ts.FunctionLikeDeclaration,
        args: ts.NodeArray<ts.Expression> | undefined | 'handed',
        walk: () => void,
        seen?: Set<ts.Node>,
    ): void {
        const verdicts: Array<[ts.ParameterDeclaration, string | undefined]> = []
        let spread = false
        fn.parameters.forEach((parameter, index) => {
            const argument = args === 'handed' ? undefined : args?.[index]
            if (argument !== undefined && ts.isSpreadElement(argument)) spread = true
            const why =
                args === 'handed'
                    ? 'it is handed to another function, which calls it with what it likes'
                    : spread
                      ? 'its call spreads its arguments'
                      : parameter.dotDotDotToken !== undefined
                        ? 'it is a rest parameter'
                        : argument === undefined
                          ? 'its call hands it nothing'
                          : this.actorRefusal(argument, new Set(seen))
            verdicts.push([parameter, why])
        })
        const saved = verdicts.map(([parameter]): [ts.ParameterDeclaration, boolean, string | undefined] => [
            parameter,
            this.bound.has(parameter),
            this.bound.get(parameter),
        ])
        for (const [parameter, why] of verdicts) this.bound.set(parameter, why)
        try {
            walk()
        } finally {
            for (const [parameter, had, why] of saved) {
                if (had) this.bound.set(parameter, why)
                else this.bound.delete(parameter)
            }
        }
    }

    /** Why an `authorize` call's actor is not the caller this request resolved, or undefined when it is. */
    private authorizeRefusal(node: ts.CallExpression | ts.NewExpression): string | undefined {
        const where = `\`${this.snippet(node)}\` (line ${this.src.sf.getLineAndCharacterOfPosition(node.getStart(this.src.sf)).line + 1})`
        const actor = node.arguments?.[0]
        if (actor === undefined) return `${where} is handed no actor`
        if (ts.isSpreadElement(actor)) return `${where} spreads its arguments, so its actor is out of sight`
        const why = this.actorRefusal(actor, new Set())
        if (why !== undefined) return `${where}: ${why}`
        // The session form, `authorize(user, activeOrgId, action, subject)`: the person is judged with their session's
        // role in the org it is handed, so that org is the session's too (the header's "WHOSE ORG").
        // With a spread after it (`authorize(user, org, ...rest)`), the second argument may be the org too, so it is judged
        // as one. One the spread hides (`authorize(user, ...rest)`) is out of sight here; the kit refuses it when it runs.
        const args = node.arguments ?? []
        const spreadAfter = args.slice(2).some((argument) => ts.isSpreadElement(argument))
        if (args.length >= 2 && (args.length === 4 || spreadAfter) && !(spreadAfter && ts.isSpreadElement(args[1]!))) {
            const org = this.orgRefusal(args[1]!)
            if (org !== undefined) return `${where}: ${org}`
        }
        return undefined
    }

    /**
     * Why the org a session's person is judged in (`authorize`'s second argument of four, `abilityActorFromUser`'s
     * second) is not one the handler resolved from the session, or undefined when it brings in nothing of the request
     * (`clientInput`): the header's "WHOSE ORG". The kit refuses any org but the session's when it runs; this names a
     * request-derived one where it is written.
     */
    private orgRefusal(org: ts.Expression): string | undefined {
        if (ts.isSpreadElement(org)) return 'its org is spread, so it is out of sight'
        const saved = this.followLocalCalls
        this.followLocalCalls = true
        this.orgSteps = 0
        let input: string | undefined
        try {
            input = this.clientInput(org, new Set())
        } finally {
            this.followLocalCalls = saved
        }
        if (input === undefined) return undefined
        return `its org \`${this.snippet(org)}\` is taken from \`${input}\`, ${ORG_REFUSAL}`
    }

    /**
     * Why `expression`, an actor, is not one the handler resolved for its request, or undefined when it is: the
     * header's "WHOSE ACTOR". `seen` stops a binding defined in terms of itself.
     */
    private actorRefusal(expression: ts.Expression, seen: Set<ts.Node>): string | undefined {
        // A budget per actor judged, so no shape of the file can run the scan out of stack or time: past it, the
        // actor is refused, as anything the scan cannot follow is.
        if (this.depth === 0) this.steps = 0
        if (++this.steps > ACTOR_STEPS || this.depth >= ACTOR_DEPTH) {
            return `\`${this.snippet(expression)}\` is bound through more steps than the scan follows`
        }
        this.depth++
        try {
            return this.traceActor(expression, seen)
        } finally {
            this.depth--
        }
    }

    private traceActor(expression: ts.Expression, seen: Set<ts.Node>): string | undefined {
        let e = unwrap(expression)
        while (ts.isAwaitExpression(e)) e = unwrap(e.expression)
        if (ts.isIdentifier(e)) return this.bindingRefusal(e, seen)
        // `ctx.actor`, `session.user`, `users[0]`: the object's, picked by a key that brings in nothing of the request.
        if (ts.isElementAccessExpression(e)) {
            const key = this.clientInput(e.argumentExpression, new Set())
            if (key !== undefined) return `\`${this.snippet(e)}\` is picked by \`${key}\`, which the request supplied`
            return this.actorRefusal(e.expression, seen)
        }
        if (ts.isPropertyAccessExpression(e)) {
            // `ctx.actor` on the parameter of the function `withServiceCaller` calls.
            const receiver = unwrap(e.expression)
            if (SERVICE_FIELDS.has(e.name.text) && ts.isIdentifier(receiver) && this.isServiceContext(receiver)) {
                return undefined
            }
            return this.actorRefusal(e.expression, seen)
        }
        if (ts.isCallExpression(e)) return this.resolverRefusal(e, seen)
        // Each arm on a path of its own: `seen` guards a cycle, not a name used twice.
        if (ts.isConditionalExpression(e)) {
            return this.actorRefusal(e.whenTrue, new Set(seen)) ?? this.actorRefusal(e.whenFalse, new Set(seen))
        }
        if (ts.isBinaryExpression(e) && isShortCircuit(e.operatorToken.kind)) {
            return this.actorRefusal(e.left, new Set(seen)) ?? this.actorRefusal(e.right, new Set(seen))
        }
        if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.CommaToken) {
            return this.actorRefusal(e.right, seen)
        }
        return `\`${this.snippet(e)}\` is built in place, not resolved from the session`
    }

    /** Why a name, used as an actor, is not one the handler resolved for its request, or undefined when it is. */
    private bindingRefusal(id: ts.Identifier, seen: Set<ts.Node>): string | undefined {
        const name = `\`${id.text}\``
        const decl = declarationOf(this.src, id)
        if (decl === undefined) return `${name} is not declared in this file or imported (a global, say)`
        // A module's binding: bound when the module loads, never from a request.
        if (isImportBinding(decl)) return undefined
        const symbol = this.src.checker.getSymbolAtLocation(id)
        const reassigned = symbol !== undefined && this.src.reassigned.has(symbol)
        const parameter = parameterOf(decl)
        if (parameter !== undefined) {
            return reassigned
                ? `${name} is a parameter the function assigns, so it no longer holds what it was handed`
                : this.parameterRefusal(parameter, name, decl)
        }
        const owner = enclosingFunction(decl)
        if (owner === undefined) {
            // Module scope, or an ambient `declare`: bound once, when the module loads, unless the file assigns it.
            return reassigned
                ? `${name} is a module-level variable the file assigns, so it can hold another request's caller`
                : undefined
        }
        if (!this.invoked.has(owner) && !this.resolving.has(owner)) {
            return (
                `${name} is captured from an enclosing function (${this.label(owner)}), bound when that ran (a page's ` +
                `render, say), not for this request`
            )
        }
        const variable = variableOf(decl)
        if (variable === undefined) return `${name} is not a variable bound from a value`
        if (seen.has(variable)) return `${name} is defined in terms of itself`
        seen.add(variable)
        // A destructuring default (`const { user = body.user } = …`) is a value it may be bound to.
        for (const fallback of defaultsOf(decl)) {
            const why = this.actorRefusal(fallback, seen)
            if (why !== undefined) return why
        }
        // A `let` the handler assigns (`let user; try { user = await auth.requireUser() } catch { … }`): every value
        // it is given must be one, and a write the scan cannot read (`++`, a destructuring target) refuses it.
        const values = boundValues(this.src, decl, variable, owner, reassigned)
        if (values === undefined) return `${name} is assigned in a way the scan does not follow`
        if (values.length === 0) return `${name} is bound with no value of its own (a loop's element, say)`
        for (const value of values) {
            const why = this.actorRefusal(value, new Set(seen))
            if (why !== undefined) return why
        }
        return undefined
    }

    /** Why a parameter, used as an actor, is not one the handler resolved for its request, or undefined when it is. */
    private parameterRefusal(parameter: ts.ParameterDeclaration, name: string, decl: ts.Node): string | undefined {
        if (this.bound.has(parameter)) {
            const why = this.bound.get(parameter)
            if (why === undefined) return undefined
            return `${name} is a parameter of ${this.label(parameter.parent)}, and its call does not hand it the caller: ${why}`
        }
        const fn = parameter.parent
        if (fn === this.entry) {
            if (this.kind === 'action') return `${name} is a parameter of the Server Action: the client sends it`
            if (this.kind === 'page') return `${name} is a parameter of the page: Next fills it from the URL`
            return `${name} is a parameter of the handler: Next fills it from the request`
        }
        if (this.wrapperHanded.has(fn)) {
            // `withServiceCaller` builds the `actor` it hands its function from the key it verified, and is trusted as
            // the gate `service/` requires is. Any other route wrapper may hand on the request (`withPortErrors`'s
            // `request`, Next's `params`). An action's wrapper passes on the client's arguments, and a page's its props.
            if (this.kind === 'route' && this.serviceHanded.has(fn)) {
                // Its `actor` and `identity`, destructured; not its `request` or `params`, which the client writes.
                if (isServiceField(decl, parameter)) return undefined
                return (
                    `${name} is a parameter of the function \`withServiceCaller\` calls: only its \`actor\` and ` +
                    `\`identity\` are the caller`
                )
            }
            if (this.kind === 'route') {
                return (
                    `${name} is a parameter of the function a wrapper calls, which may hand on the request: only ` +
                    "the actor of SSSB's `withServiceCaller` (`@sssb/kit/server-lib/service-caller`) is taken for the " +
                    'caller, in a function nothing else in the file names'
                )
            }
            return this.kind === 'action'
                ? `${name} is a parameter of the function the action's wrapper calls, which passes on what the client sends`
                : `${name} is a parameter of the function the page's wrapper calls, which passes on its props`
        }
        if (!this.invoked.has(fn) && !this.resolving.has(fn)) {
            return `${name} is a parameter of an enclosing function (${this.label(fn)}), captured, not bound for this request`
        }
        return (
            `${name} is a parameter of a callback, holding whatever calls it hands it (an element of a list, a ` +
            `promise's value)`
        )
    }

    /**
     * Why a call's result, used as an actor, is not one the handler resolved for its request, or undefined when it is.
     *
     * An awaited helper of the app's own counts (safeinsights/sssb#364's open question): `const user = await
     * currentUser()` is how an app wraps the session, and its code is out of sight as every imported helper's is. It is
     * trusted to resolve the caller as `auth.requireUser()` does, so what it is handed is judged instead: nothing that
     * names a parameter or a captured value (`clientInput`), so `parse(await request.json())` is refused. A helper of
     * this file is read: every `return` of it must be such an actor.
     */
    private resolverRefusal(call: ts.CallExpression, seen: Set<ts.Node>): string | undefined {
        const callee = unwrap(call.expression)
        const text = `\`${this.snippet(callee)}(…)\``
        // SSSB's resolver of a session or a person's token, handed the request it verifies.
        const personCaller = this.personCallerRefusal(call, callee)
        if (personCaller !== null) return personCaller
        // A person whose session lacks a required second factor is nobody to authorize (`AuthPort.pendingSecondFactor`,
        // safeinsights/sssb#421), though it would otherwise pass as an imported helper handed nothing of the request.
        if (namesMember(callee, PENDING_MEMBER) || this.computedSessionMember(callee)) {
            return `${text} is a person whose session lacks a required second factor, who is nobody to authorize`
        }
        // The session, on a module's binding: `auth.requireUser()`, `auth.getCurrentUser()`.
        if (ts.isPropertyAccessExpression(callee) && SESSION_METHODS.has(callee.name.text)) {
            const receiver = unwrap(callee.expression)
            if (
                ts.isIdentifier(receiver) &&
                this.isSessionReceiver(receiver) &&
                call.arguments.every((argument) => this.clientInput(argument, new Set()) === undefined)
            ) {
                return undefined
            }
        }
        if (ts.isIdentifier(callee)) {
            const decl = declarationOf(this.src, callee)
            const imported = valueImportOf(decl)
            // Two of SSSB's builders make an actor of the user or identity they are first handed, so the actor is that
            // argument's. Any other (`abilityActorFromCredential`, `machineActor`) is judged below as a helper is.
            if (imported?.kind === 'named' && FIRST_ARGUMENT_BUILDERS.has(imported.name)) {
                const first = call.arguments[0]
                if (first === undefined || ts.isSpreadElement(first)) return `${text} is handed no actor to build from`
                const why = this.actorRefusal(first, seen)
                if (why !== undefined || imported.name !== 'abilityActorFromUser') return why
                // The org the session's person is built to act in (the header's "WHOSE ORG").
                const org = call.arguments[1]
                if (org === undefined) return `${text} is handed no org`
                const refused = this.orgRefusal(org)
                return refused === undefined ? undefined : `${text}: ${refused}`
            }
            // A function of this file: read, every return judged, its parameters bound to what this call hands them.
            const local = imported === undefined ? this.localFunction(callee) : undefined
            if (local !== undefined) return this.returnsRefusal(local, call, seen)
        }
        let head: ts.Expression = callee
        while (ts.isPropertyAccessExpression(head) || ts.isElementAccessExpression(head)) head = unwrap(head.expression)
        if (ts.isIdentifier(head) && isImportBinding(declarationOf(this.src, head))) {
            for (const argument of call.arguments) {
                const input = this.clientInput(argument, new Set())
                if (input !== undefined) {
                    return (
                        `${text} is handed \`${input}\`, which the request, the client or an enclosing function supplied, ` +
                        `so what it returns is not the caller the handler resolved`
                    )
                }
            }
            return undefined
        }
        // A call on a parameter (`request.json()`) or on a captured value names that as the reason.
        const why = ts.isIdentifier(head) ? this.bindingRefusal(head, seen) : undefined
        if (why !== undefined) return `${text} reads it: ${why}`
        return (
            `${text} is neither the session (\`auth.requireUser()\`, \`auth.getCurrentUser()\`), one of SSSB's ` +
            `\`abilityActorFrom*\` builders, nor a helper imported from another module`
        )
    }

    /**
     * For a call to SSSB's `requirePersonCaller` (PERSON_CALLER: imported from that module, under any local name or
     * through a namespace import), why its result is not the caller, or undefined when it is; null for any other call.
     * It verifies the token in the request it is handed, or reads the session, so the request it is handed is not
     * judged. Its verifier is: a function written in the route could return anyone, so it must be a name imported from
     * another module (or a member of a namespace import), where the app registers it once. A route's only: a page or a
     * Server Action has no request of its own to hand it, and a browser sends no token header on either.
     */
    private personCallerRefusal(call: ts.CallExpression, callee: ts.Expression): string | undefined | null {
        let imported: ValueImport | undefined
        if (ts.isIdentifier(callee)) imported = valueImportOf(declarationOf(this.src, callee))
        else if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(unwrap(callee.expression))) {
            const ns = valueImportOf(declarationOf(this.src, unwrap(callee.expression) as ts.Identifier))
            if (ns?.kind === 'namespace' && callee.name.text === PERSON_CALLER.name) imported = ns
        }
        // `requirePersonCaller.call(…)`, `.apply`, `.bind`: the arguments it is handed are not the call's own.
        if (
            ts.isPropertyAccessExpression(callee) &&
            ts.isIdentifier(unwrap(callee.expression)) &&
            this.isPinnedPersonCaller(unwrap(callee.expression) as ts.Identifier)
        ) {
            return `\`${this.snippet(callee)}(…)\` hands \`requirePersonCaller\` arguments the scan cannot read`
        }
        if (imported === undefined || !this.sameModule(this.src, imported.module, PERSON_CALLER.module)) return null
        if (imported.kind === 'named' && imported.name !== PERSON_CALLER.name) return null
        const text = `\`${this.snippet(callee)}(…)\``
        if (this.kind !== 'route') return `${text} resolves a route's caller, not a page's or a Server Action's`
        // A spread anywhere moves which argument is the verifier, so none is read.
        if (call.arguments.some((argument) => ts.isSpreadElement(argument))) {
            return `${text} is handed a spread, so its verifier is out of sight`
        }
        const verifier = call.arguments[1]
        if (verifier === undefined) return `${text} is handed no verifier`
        if (!this.isImportedName(unwrap(verifier))) {
            return (
                `${text} is handed the verifier \`${this.snippet(verifier)}\`, which is not a name imported from another ` +
                `module: a verifier written in the route could return anyone`
            )
        }
        return undefined
    }

    /** A name bound to SSSB's `requirePersonCaller` by a named import of its module (PERSON_CALLER). */
    private isPinnedPersonCaller(id: ts.Identifier): boolean {
        const imported = valueImportOf(declarationOf(this.src, id))
        return (
            imported?.kind === 'named' &&
            this.sameModule(this.src, imported.module, PERSON_CALLER.module) &&
            imported.name === PERSON_CALLER.name
        )
    }

    /** Whether `callee` reads SSSB's `auth` by a key that is not written out (`auth[key]`), which may name any member. */
    private computedSessionMember(callee: ts.Expression): boolean {
        for (let e = unwrap(callee); ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e);) {
            const receiver = unwrap(e.expression)
            if (ts.isElementAccessExpression(e) && this.isSssbAuth(receiver)) {
                const key = this.writtenKey(e.argumentExpression)
                if (key === undefined || key === PENDING_MEMBER) return true
            }
            e = receiver
        }
        return false
    }

    /** Whether `e` is SSSB's `auth`: the named import, or the member of the module's namespace import. */
    private isSssbAuth(e: ts.Expression): boolean {
        const namespaced =
            (ts.isPropertyAccessExpression(e) && e.name.text === 'auth') ||
            (ts.isElementAccessExpression(e) && this.writtenKey(e.argumentExpression) === 'auth')
        const head = namespaced ? unwrap((e as ts.PropertyAccessExpression | ts.ElementAccessExpression).expression) : e
        if (!ts.isIdentifier(head)) return false
        const imported = valueImportOf(declarationOf(this.src, head))
        if (imported === undefined || !this.sameModule(this.src, imported.module, ADAPTERS_MODULE)) return false
        return namespaced ? imported.kind === 'namespace' : imported.kind === 'named' && imported.name === 'auth'
    }

    /** The key an element access writes out: a string literal, or a `const` bound to one. */
    private writtenKey(key: ts.Expression): string | undefined {
        if (ts.isStringLiteralLike(key)) return key.text
        if (!ts.isIdentifier(key)) return undefined
        const decl = declarationOf(this.src, key)
        if (!decl || !ts.isVariableDeclaration(decl) || !(ts.getCombinedNodeFlags(decl) & ts.NodeFlags.Const)) {
            return undefined
        }
        const value = decl.initializer && unwrap(decl.initializer)
        return value && ts.isStringLiteralLike(value) ? value.text : undefined
    }

    /** An imported value's name (`cliTokens`), or a member of a namespace import (`tokens.cli`). */
    private isImportedName(e: ts.Expression): boolean {
        if (ts.isIdentifier(e)) return valueImportOf(declarationOf(this.src, e)) !== undefined
        if (!ts.isPropertyAccessExpression(e) || !ts.isIdentifier(e.name)) return false
        const head = unwrap(e.expression)
        return ts.isIdentifier(head) && valueImportOf(declarationOf(this.src, head))?.kind === 'namespace'
    }

    /** Why a function of this file, called as `call`, does not return an actor the handler resolved; undefined if it does. */
    private returnsRefusal(
        fn: ts.FunctionLikeDeclaration,
        call: ts.CallExpression,
        seen: Set<ts.Node>,
    ): string | undefined {
        // `seen` is this trace's path; `resolving` also stops a cycle the walk enters, where an argument of a call it
        // follows starts a path of its own. The function joins both only once this call's arguments are judged.
        if (seen.has(fn) || this.resolving.has(fn)) return `\`${this.snippet(call.expression)}\` calls itself`
        if (fn.body === undefined || fn.asteriskToken !== undefined) {
            return `\`${this.snippet(call.expression)}\` returns no actor the scan can read`
        }
        const body = fn.body
        let why: string | undefined
        try {
            // The call's arguments are judged first (`a(a(me))` is two calls, not a cycle), then its body.
            this.withBindings(
                fn,
                call.arguments,
                () => {
                    seen.add(fn)
                    this.resolving.add(fn)
                    if (!ts.isBlock(body)) {
                        why = this.actorRefusal(body, seen)
                        return
                    }
                    const returns: ts.Expression[] = []
                    let bare = false
                    const collect = (node: ts.Node): void => {
                        if (ts.isFunctionLike(node) || ts.isClassLike(node)) return
                        if (ts.isReturnStatement(node)) {
                            if (node.expression === undefined) bare = true
                            else returns.push(node.expression)
                        }
                        ts.forEachChild(node, collect)
                    }
                    collect(body)
                    if (bare || returns.length === 0) {
                        why = `\`${this.snippet(call.expression)}\` has a path that returns no actor`
                        return
                    }
                    for (const value of returns) {
                        why = this.actorRefusal(value, new Set(seen))
                        if (why !== undefined) return
                    }
                },
                seen,
            )
        } finally {
            this.resolving.delete(fn)
            seen.delete(fn)
        }
        return why
    }

    /**
     * The first name in `node` that brings in what the request, the client or an enclosing function supplied: a
     * parameter (but one of this file's functions bound to the caller), a name captured from a function the walk did
     * not run, `this`, `arguments`, `next/headers` (imported, or loaded by `import()` or `require()`), a module-level
     * name the file assigns, or a local, module-level value or function or class of the file that reads one (or a local
     * with no value of its own, or written in a way `boundValues` does not follow). Undefined when there is none: other
     * imports, module-level values and globals bring in nothing of the request.
     */
    private clientInput(node: ts.Node, seen: Set<ts.Node>): string | undefined {
        // Past ACTOR_DEPTH nested bindings, the scan cannot follow it: taken for input, so the helper's result is refused.
        if (this.inputDepth >= ACTOR_DEPTH) return 'a binding nested deeper than the scan follows'
        this.inputDepth++
        try {
            return this.firstInput(node, seen)
        } finally {
            this.inputDepth--
        }
    }

    private firstInput(node: ts.Node, seen: Set<ts.Node>): string | undefined {
        let found: string | undefined
        const visit = (n: ts.Node): void => {
            if (found !== undefined || ts.isTypeNode(n)) return
            // What `this` holds is whatever the function was called on.
            if (n.kind === ts.SyntaxKind.ThisKeyword) {
                found = 'this'
                return
            }
            // `await import('next/headers')`: what reads the request, loaded where it is used.
            if (ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword) {
                const specifier = n.arguments[0]
                if (
                    specifier === undefined ||
                    !ts.isStringLiteralLike(specifier) ||
                    specifier.text === 'next/headers'
                ) {
                    found = 'import(…)'
                    return
                }
            }
            // `require(…)`, the global one: a module loaded where it is used, `next/headers` among them.
            if (
                ts.isCallExpression(n) &&
                ts.isIdentifier(n.expression) &&
                n.expression.text === 'require' &&
                isGlobalDeclaration(declarationOf(this.src, n.expression))
            ) {
                found = 'require(…)'
                return
            }
            // `activeTeam(user)`, a function of this file: what it is handed, and its body with each parameter bound
            // to that (only while an org is judged).
            if (this.followLocalCalls && ts.isCallExpression(n)) {
                const local = this.localFunction(unwrap(n.expression))
                if (local !== undefined) {
                    found = this.localCallInput(local, n, seen)
                    return
                }
            }
            // `orgs.find((o) => …)`, `db.withTenant(id, (trx) => …)`: a callback's parameters hold what the call it is
            // handed gives it, and that call's callee and other arguments are read where they stand, so only its body
            // is read here, its parameters bound to nothing of the request (only while an org is judged).
            if (
                this.followLocalCalls &&
                isFunctionLiteral(n) &&
                ts.isCallExpression(n.parent) &&
                n.parent.arguments.some((argument) => argument === n)
            ) {
                found = this.boundFunctionInput(n, seen)
                return
            }
            if (ts.isIdentifier(n) && isReference(n) && this.suppliesInput(n, seen)) {
                found = n.text
                return
            }
            ts.forEachChild(n, visit)
        }
        visit(node)
        return found
    }

    /**
     * The first name a call of a function of this file brings in from the request (`clientInput`), reading the call by
     * what it hands the function: each argument, then the function (its parameters' defaults and its body) with every
     * parameter bound to its argument, none of which brings in anything. A spread argument, and a call of a function
     * already being read (recursion, or one whose `return`s are being judged as an actor), are out of sight, and so
     * taken for input.
     */
    private localCallInput(
        fn: ts.FunctionLikeDeclaration,
        call: ts.CallExpression,
        seen: Set<ts.Node>,
    ): string | undefined {
        for (const argument of call.arguments) {
            if (ts.isSpreadElement(argument)) return '...'
            const input = this.clientInput(argument, seen)
            if (input !== undefined) return input
        }
        // Already being read, under bindings of its own: out of sight here, so taken for input.
        if (this.resolving.has(fn) || seen.has(fn)) return `${this.snippet(call.expression)}(…)`
        return this.boundFunctionInput(fn, seen)
    }

    /**
     * The first name `fn` (its parameters' defaults and its body) brings in from the request, with every parameter
     * bound to nothing of the request: for a call or a callback whose arguments are read elsewhere. Past ACTOR_STEPS
     * functions read for one org, taken for input, so no shape of the file can run the scan out of time.
     */
    private boundFunctionInput(fn: ts.FunctionLikeDeclaration, seen: Set<ts.Node>): string | undefined {
        if (++this.orgSteps > ACTOR_STEPS) return 'more calls than the scan follows'
        if (this.resolving.has(fn) || seen.has(fn)) return `${this.snippet(fn)}`
        const saved = fn.parameters.map((parameter): [ts.ParameterDeclaration, boolean, string | undefined] => [
            parameter,
            this.bound.has(parameter),
            this.bound.get(parameter),
        ])
        for (const parameter of fn.parameters) this.bound.set(parameter, undefined)
        this.resolving.add(fn)
        seen.add(fn)
        try {
            // Its parts, not the function itself, which as a callback would be read here again: each parameter whole (a
            // default, and a destructuring pattern's own defaults and computed keys), then the body.
            for (const parameter of fn.parameters) {
                const input = this.clientInput(parameter, seen)
                if (input !== undefined) return input
            }
            return fn.body === undefined ? undefined : this.clientInput(fn.body, seen)
        } finally {
            seen.delete(fn)
            this.resolving.delete(fn)
            for (const [parameter, had, why] of saved) {
                if (had) this.bound.set(parameter, why)
                else this.bound.delete(parameter)
            }
        }
    }

    private suppliesInput(id: ts.Identifier, seen: Set<ts.Node>): boolean {
        const symbol = ts.isShorthandPropertyAssignment(id.parent)
            ? this.src.checker.getShorthandAssignmentValueSymbol(id.parent)
            : this.src.checker.getSymbolAtLocation(id)
        const decl = preferBody(symbol?.declarations)
        // `arguments` is the function's arguments.
        if (decl === undefined) return id.text === 'arguments'
        if (isImportBinding(decl)) {
            // The request's own headers and cookies, the one way a Server Action reads its request.
            const imported = valueImportOf(decl)
            if (imported?.module !== 'next/headers') return false
            return imported.kind === 'namespace' || REQUEST_READERS.has(imported.name)
        }
        const reassigned = symbol !== undefined && this.src.reassigned.has(symbol)
        const parameter = parameterOf(decl)
        if (parameter !== undefined) {
            return reassigned || !(this.bound.has(parameter) && this.bound.get(parameter) === undefined)
        }
        const owner = enclosingFunction(decl)
        if (owner !== undefined && !this.invoked.has(owner) && !this.resolving.has(owner)) return true
        if (seen.has(decl)) return false
        seen.add(decl)
        // A function or class of the file reads what it names (`function who() { return body.id }`, a module-level
        // `function token() { return headers() }`).
        if (ts.isFunctionDeclaration(decl) || ts.isClassDeclaration(decl)) {
            return reassigned || this.clientInput(decl, seen) !== undefined
        }
        // Module scope: bound when the module loads, unless the file assigns it (another request may have) or binds
        // it to what reads the request (`const h = headers`).
        if (owner === undefined) {
            if (reassigned) return true
            const variable = variableOf(decl)
            return variable?.initializer !== undefined && this.clientInput(variable.initializer, seen) !== undefined
        }
        const variable = variableOf(decl)
        if (variable === undefined) return true
        if (defaultsOf(decl).some((fallback) => this.clientInput(fallback, seen) !== undefined)) return true
        const values = boundValues(this.src, decl, variable, owner, reassigned)
        if (values === undefined || values.length === 0) return true
        return values.some((value) => this.clientInput(value, seen) !== undefined)
    }

    /** A name that is the whole parameter of a function `withServiceCaller` is handed in a route (`ctx`). */
    private isServiceContext(id: ts.Identifier): boolean {
        const decl = declarationOf(this.src, id)
        return (
            this.kind === 'route' &&
            decl !== undefined &&
            ts.isParameter(decl) &&
            ts.isIdentifier(decl.name) &&
            this.serviceHanded.has(decl.parent) &&
            !this.isReassigned(id)
        )
    }

    private isReassigned(id: ts.Identifier): boolean {
        const symbol = this.src.checker.getSymbolAtLocation(id)
        return symbol !== undefined && this.src.reassigned.has(symbol)
    }

    /**
     * The `auth` a session method is called on: an import (SSSB's adapters, or an app's re-export), or an ambient
     * `declare` at module scope. Not an object of the file's own, whose `requireUser` could return anything.
     */
    private isSessionReceiver(id: ts.Identifier): boolean {
        const decl = declarationOf(this.src, id)
        if (decl === undefined) return false
        if (isImportBinding(decl)) return true
        return (
            !this.isReassigned(id) &&
            ts.isVariableDeclaration(decl) &&
            decl.initializer === undefined &&
            enclosingFunction(decl) === undefined &&
            (ts.getCombinedModifierFlags(decl) & ts.ModifierFlags.Ambient) !== 0
        )
    }

    /** A function, as a failure names it. */
    private label(fn: ts.Node): string {
        const named = fn as ts.Node & { name?: ts.Node }
        const line = this.src.sf.getLineAndCharacterOfPosition(fn.getStart(this.src.sf)).line + 1
        return named.name !== undefined && ts.isIdentifier(named.name)
            ? `\`${named.name.text}\`, line ${line}`
            : `the function at line ${line}`
    }

    /** A node's source on one line, cut short. */
    private snippet(node: ts.Node): string {
        const text = node.getText(this.src.sf).replace(/\s+/g, ' ')
        return text.length > 60 ? `${text.slice(0, 59)}…` : text
    }

    private statements(list: readonly ts.Statement[], outcome: Outcome): void {
        for (const statement of list) {
            this.statement(statement, outcome)
            if (alwaysExits(this.src, statement)) return
        }
    }

    private statement(s: ts.Statement, outcome: Outcome): void {
        if (ts.isExpressionStatement(s)) this.visit(s.expression, outcome)
        else if (ts.isVariableStatement(s)) this.visit(s.declarationList, outcome)
        else if (ts.isReturnStatement(s) || ts.isThrowStatement(s)) {
            if (s.expression) this.visit(s.expression, outcome)
        } else if (ts.isIfStatement(s)) {
            const condition = constantTruth(this.src, s.expression)
            this.visit(s.expression, outcome)
            if (condition !== false) this.statement(s.thenStatement, outcome)
            if (condition !== true && s.elseStatement) this.statement(s.elseStatement, outcome)
        } else if (ts.isBlock(s)) this.statements(s.statements, outcome)
        else if (ts.isTryStatement(s)) {
            // A throw in the `try` goes on only if the `catch` rethrows on every path: it neither falls through, nor
            // returns, nor jumps out of itself (`break`, `continue`). A throw in either, or a promise either returns,
            // goes on only if the `finally` has no way to leave in its place. A promise the `try` returns (`return p`,
            // not `return await p`, which throws inside it) is not caught by the `catch`.
            const finallyMayLeave = s.finallyBlock !== undefined && leavesBlock(s.finallyBlock, true)
            const catchSwallows =
                s.catchClause !== undefined &&
                (!alwaysExits(this.src, s.catchClause.block) || leavesBlock(s.catchClause.block, true))
            const thrown = outcome.thrown && !finallyMayLeave
            const returned = outcome.returned && !finallyMayLeave
            const runs = outcome.runs
            this.statements(s.tryBlock.statements, { thrown: thrown && !catchSwallows, returned, runs })
            if (s.catchClause) this.statements(s.catchClause.block.statements, { thrown, returned, runs })
            if (s.finallyBlock) this.statements(s.finallyBlock.statements, outcome)
        } else if (ts.isWhileStatement(s)) {
            const condition = constantTruth(this.src, s.expression)
            this.visit(s.expression, outcome)
            if (condition !== false) this.statement(s.statement, outcome)
        } else if (ts.isDoStatement(s)) {
            this.statement(s.statement, outcome)
            // The condition runs only when the body falls through or continues; a body that always returns
            // never reaches it.
            if (reachesLoopEnd(this.src, s)) this.visit(s.expression, outcome)
        } else if (ts.isForStatement(s)) {
            if (s.initializer) this.visit(s.initializer, outcome)
            const condition = s.condition ? constantTruth(this.src, s.condition) : true
            if (s.condition) this.visit(s.condition, outcome)
            if (condition !== false) {
                this.statement(s.statement, outcome)
                if (s.incrementor && reachesLoopEnd(this.src, s)) this.visit(s.incrementor, outcome)
            }
        } else if (ts.isForOfStatement(s) || ts.isForInStatement(s)) {
            this.visit(s.expression, outcome)
            this.statement(s.statement, outcome)
        } else if (ts.isSwitchStatement(s)) {
            this.visit(s.expression, outcome)
            for (const clause of s.caseBlock.clauses) {
                if (ts.isCaseClause(clause)) this.visit(clause.expression, outcome)
                this.statements(clause.statements, outcome)
            }
        } else if (ts.isLabeledStatement(s)) this.statement(s.statement, outcome)
        // Anything else (a function or class declaration, an import, an enum) runs nothing on this path that
        // the scan credits: fail closed.
    }
}

/** The members of SSSB's auth port that resolve the session's caller. */
const SESSION_METHODS: ReadonlySet<string> = new Set(['requireUser', 'getCurrentUser'])

/**
 * SSSB's resolver of a route's person caller, by the session or a credential of the app's own in a header
 * (`@sssb/kit/server-lib/person-caller`): its result is the caller (`Reach.personCallerRefusal`). Pinned to its module,
 * as `authorize` is: an app's function of the same name is a helper handed the request.
 */
const PERSON_CALLER = { module: '@sssb/kit/server-lib/person-caller', name: 'requirePersonCaller' } as const

/**
 * SSSB's wrapper of a service route (`@sssb/kit/server-lib/service-caller`), which verifies the machine caller and
 * builds the actor it hands its function (safeinsights/sssb#942). Pinned to its module, as `authorize` is: the
 * `service/` gate, and the trust in the `actor` it hands, hold only for a call to it, under any local name or through
 * a namespace import of its module. A wrapper of the app's own under the same name is any other wrapper.
 */
const SERVICE_CALLER = { module: '@sssb/kit/server-lib/service-caller', name: 'withServiceCaller' } as const

/** Whether `callee` is SSSB's `withServiceCaller` (SERVICE_CALLER), by the file its import resolves to. */
function isKitServiceCaller(
    src: Source,
    callee: ts.Expression,
    sameModule: (src: Source, specifier: string, spelled: string) => boolean,
): boolean {
    const e = unwrap(callee)
    let imported: ValueImport | undefined
    if (ts.isIdentifier(e)) {
        imported = valueImportOf(declarationOf(src, e))
        if (imported?.kind !== 'named' || imported.name !== SERVICE_CALLER.name) return false
    } else if (ts.isPropertyAccessExpression(e) && ts.isIdentifier(unwrap(e.expression))) {
        if (e.name.text !== SERVICE_CALLER.name) return false
        imported = valueImportOf(declarationOf(src, unwrap(e.expression) as ts.Identifier))
        if (imported?.kind !== 'namespace') return false
    } else return false
    return sameModule(src, imported.module, SERVICE_CALLER.module)
}

/** What every refusal of a session's org says (`orgRefusal`), and what `actorNote` knows one by. */
const ORG_REFUSAL = 'which the request, the client or an enclosing function supplied, not the session'

/** SSSB's actor builders whose actor is the user or verified identity they are first handed, by exported name. */
const FIRST_ARGUMENT_BUILDERS: ReadonlySet<string> = new Set(['abilityActorFromUser', 'abilityActorFromService'])

/** Where an app imports SSSB's `auth` from. */
const ADAPTERS_MODULE = '@sssb/kit/adapters/index'

/** The auth port's answer for a session that lacks a required second factor: never an actor (safeinsights/sssb#421). */
const PENDING_MEMBER = 'pendingSecondFactor'

/** Whether `callee`, or anything it is read through, is the member `name`: `x.name`, `x["name"]`, `x.name.call`. */
function namesMember(callee: ts.Expression, name: string): boolean {
    for (let e = unwrap(callee); ;) {
        if (ts.isPropertyAccessExpression(e)) {
            if (e.name.text === name) return true
        } else if (ts.isElementAccessExpression(e)) {
            if (ts.isStringLiteralLike(e.argumentExpression) && e.argumentExpression.text === name) return true
        } else return false
        e = unwrap(e.expression)
    }
}

/** How deep, and how many steps in all, the scan follows one actor before it refuses it as out of its sight. */
const ACTOR_DEPTH = 200
const ACTOR_STEPS = 20_000

/** How many outcome-and-binding combinations one function is walked under (`Reach.invoke`). */
const MAX_WALKS = 64

/** What the function `withServiceCaller` calls is handed of its caller: the machine it verified, and its identity. */
const SERVICE_FIELDS: ReadonlySet<string> = new Set(['actor', 'identity'])

/** A name destructured as one of SERVICE_FIELDS, at the top of the parameter (`({ actor }) => …`). */
function isServiceField(decl: ts.Node, parameter: ts.ParameterDeclaration): boolean {
    if (
        !ts.isBindingElement(decl) ||
        decl.parent !== parameter.name ||
        !ts.isObjectBindingPattern(decl.parent) ||
        decl.dotDotDotToken !== undefined ||
        decl.initializer !== undefined
    ) {
        return false
    }
    const key = decl.propertyName ?? decl.name
    return ts.isIdentifier(key) && SERVICE_FIELDS.has(key.text)
}

/** What `next/headers` reads of the request. */
const REQUEST_READERS: ReadonlySet<string> = new Set(['headers', 'cookies'])

/** The destructuring defaults between a declared name and its variable (`const { user = fallback } = …`). */
function defaultsOf(decl: ts.Node): ts.Expression[] {
    const out: ts.Expression[] = []
    for (
        let node: ts.Node = decl;
        ts.isBindingElement(node) || ts.isObjectBindingPattern(node) || ts.isArrayBindingPattern(node);
        node = node.parent
    ) {
        if (ts.isBindingElement(node) && node.initializer !== undefined) out.push(node.initializer)
    }
    return out
}

/**
 * Every value a local is bound to: its initializer (narrowed to its own element of an awaited `Promise.all([…])`
 * it is destructured from by position), and, when the file assigns it, the right side of each `=`, `??=`, `||=` or
 * `&&=` to it in its function, through parentheses and type assertions (`(user as T) = …`). Undefined when it is
 * written any other way (`++`, a compound assignment, a destructuring target, a default inside one, a loop's
 * variable) or declared more than once (`var user = …; var user = …`): the scan does not follow that.
 */
function boundValues(
    src: Source,
    decl: ts.Declaration,
    variable: ts.VariableDeclaration,
    owner: ts.Node,
    reassigned: boolean,
): ts.Expression[] | undefined {
    const values: ts.Expression[] = []
    if (variable.initializer !== undefined) values.push(positionalElement(src, decl, variable) ?? variable.initializer)
    const name = (decl as ts.NamedDeclaration).name
    const symbol = name !== undefined && ts.isIdentifier(name) ? src.checker.getSymbolAtLocation(name) : undefined
    if (symbol === undefined) return reassigned ? undefined : values
    if ((symbol.declarations?.length ?? 0) > 1) return undefined
    if (!reassigned) return values
    let unreadable = false
    const visit = (node: ts.Node): void => {
        if (unreadable) return
        if (ts.isIdentifier(node) && node !== name && referenceSymbol(src, node) === symbol) {
            const target = throughTypeWrappers(node)
            const parent = target.parent
            if (
                ts.isBinaryExpression(parent) &&
                parent.left === target &&
                SIMPLE_ASSIGNMENTS.has(parent.operatorToken.kind) &&
                !isWritten(targetRoot(parent))
            ) {
                values.push(parent.right)
            } else if (isWritten(targetRoot(node))) unreadable = true
        }
        ts.forEachChild(node, visit)
    }
    visit(owner)
    return unreadable ? undefined : values
}

const SIMPLE_ASSIGNMENTS: ReadonlySet<ts.SyntaxKind> = new Set([
    ts.SyntaxKind.EqualsToken,
    ts.SyntaxKind.QuestionQuestionEqualsToken,
    ts.SyntaxKind.BarBarEqualsToken,
    ts.SyntaxKind.AmpersandAmpersandEqualsToken,
])

/** The symbol a reference names: for a shorthand property (`({ user } = …)`), the variable's, not the property's. */
function referenceSymbol(src: Source, id: ts.Identifier): ts.Symbol | undefined {
    return ts.isShorthandPropertyAssignment(id.parent)
        ? src.checker.getShorthandAssignmentValueSymbol(id.parent)
        : src.checker.getSymbolAtLocation(id)
}

/** `node`, climbed through the parentheses and type-only wrappers around it (`(user as T)`, `user!`). */
function throughTypeWrappers(node: ts.Node): ts.Node {
    let at = node
    while (
        ts.isParenthesizedExpression(at.parent) ||
        ts.isAsExpression(at.parent) ||
        ts.isSatisfiesExpression(at.parent) ||
        ts.isNonNullExpression(at.parent) ||
        ts.isTypeAssertionExpression(at.parent)
    ) {
        at = at.parent
    }
    return at
}

/**
 * The outermost expression `node` sits in as part of a possible assignment target: climbed through type wrappers,
 * array and object literals, their properties and spreads, and a default inside a target (`[user = x] = …`).
 */
function targetRoot(node: ts.Node): ts.Node {
    let at = throughTypeWrappers(node)
    for (;;) {
        const parent = at.parent
        if (
            ts.isArrayLiteralExpression(parent) ||
            ts.isObjectLiteralExpression(parent) ||
            ts.isPropertyAssignment(parent) ||
            ts.isShorthandPropertyAssignment(parent) ||
            ts.isSpreadElement(parent) ||
            ts.isSpreadAssignment(parent) ||
            (ts.isBinaryExpression(parent) &&
                parent.left === at &&
                parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
                (ts.isArrayLiteralExpression(parent.parent) ||
                    ts.isPropertyAssignment(parent.parent) ||
                    ts.isShorthandPropertyAssignment(parent.parent)))
        ) {
            at = throughTypeWrappers(parent)
        } else return at
    }
}

/** Whether an expression is written: the left of an assignment, a loop's variable, or `++`/`--`'s operand. */
function isWritten(node: ts.Node): boolean {
    const parent = node.parent
    if (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent)) {
        return parent.operator === ts.SyntaxKind.PlusPlusToken || parent.operator === ts.SyntaxKind.MinusMinusToken
    }
    if (
        ts.isBinaryExpression(parent) &&
        parent.left === node &&
        parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    ) {
        return true
    }
    return (ts.isForOfStatement(parent) || ts.isForInStatement(parent)) && parent.initializer === node
}

/**
 * `const [user, body] = await Promise.all([auth.requireUser(), request.json()])`: the element of the array literal
 * a name is destructured from by position, or undefined for any other shape.
 */
function positionalElement(
    src: Source,
    decl: ts.Declaration,
    variable: ts.VariableDeclaration,
): ts.Expression | undefined {
    if (!ts.isBindingElement(decl) || decl.parent !== variable.name || !ts.isArrayBindingPattern(decl.parent)) {
        return undefined
    }
    if (variable.initializer === undefined || decl.dotDotDotToken !== undefined) return undefined
    let init = unwrap(variable.initializer)
    while (ts.isAwaitExpression(init)) init = unwrap(init.expression)
    if (!ts.isCallExpression(init) || !isGlobalMember(src, init.expression, 'Promise', 'all')) return undefined
    const list = init.arguments[0] === undefined ? undefined : unwrap(init.arguments[0])
    if (list === undefined || !ts.isArrayLiteralExpression(list)) return undefined
    const element = list.elements[decl.parent.elements.indexOf(decl)]
    return element === undefined || ts.isSpreadElement(element) || ts.isOmittedExpression(element) ? undefined : element
}

/** An import's binding: a named, default or namespace import, value or type. */
function isImportBinding(decl: ts.Declaration | undefined): boolean {
    return (
        decl !== undefined &&
        (ts.isImportSpecifier(decl) ||
            ts.isImportClause(decl) ||
            ts.isNamespaceImport(decl) ||
            ts.isImportEqualsDeclaration(decl))
    )
}

/** A global's declaration: none in reach, one in a declaration file (Node's types), or an ambient `declare`. */
function isGlobalDeclaration(decl: ts.Declaration | undefined): boolean {
    return (
        decl === undefined ||
        decl.getSourceFile().isDeclarationFile ||
        (ts.getCombinedModifierFlags(decl) & ts.ModifierFlags.Ambient) !== 0
    )
}

/** The parameter a declaration binds, through a destructuring pattern (`({ actor }) => …`), or undefined. */
function parameterOf(decl: ts.Node): ts.ParameterDeclaration | undefined {
    let node: ts.Node = decl
    while (ts.isBindingElement(node) || ts.isObjectBindingPattern(node) || ts.isArrayBindingPattern(node)) {
        node = node.parent
    }
    return ts.isParameter(node) ? node : undefined
}

/** The nearest function a declaration sits in, or undefined at module scope. */
function enclosingFunction(decl: ts.Node): ts.Node | undefined {
    for (let node = decl.parent; node !== undefined && !ts.isSourceFile(node); node = node.parent) {
        if (ts.isFunctionLike(node) || ts.isClassStaticBlockDeclaration(node)) return node
    }
    return undefined
}

function isAsync(fn: ts.FunctionLikeDeclaration): boolean {
    return hasModifier(fn, ts.SyntaxKind.AsyncKeyword)
}

/** Iteration methods that call their function argument before they return, on an array, and on an iterator that has them. */
const EAGER_ITERATION: ReadonlySet<string> = new Set([
    'every',
    'find',
    'findIndex',
    'findLast',
    'findLastIndex',
    'forEach',
    'reduce',
    'reduceRight',
    'some',
    // A comparator: called in place, and an async one's promise is read as a number (NaN), never awaited.
    'sort',
    'toSorted',
])

/** Every array iteration method: on an array all run in place; on an iterator `filter`, `flatMap`, `map` are lazy. */
const ARRAY_ITERATION: ReadonlySet<string> = new Set([...EAGER_ITERATION, 'filter', 'flatMap', 'map'])

/** A receiver that is visibly an iterator: `xs.values()`, `xs.keys()`, `xs.entries()` or `Iterator.from(…)`. */
function isIterator(src: Source, receiver: ts.Expression): boolean {
    const e = unwrap(receiver)
    if (!ts.isCallExpression(e) || !ts.isPropertyAccessExpression(e.expression)) return false
    const name = e.expression.name.text
    const target = unwrap(e.expression.expression)
    // `Object.entries(m)` and its siblings return arrays, not iterators.
    if (ts.isIdentifier(target) && target.text === 'Object' && declarationOf(src, target) === undefined) return false
    if (name === 'values' || name === 'keys' || name === 'entries') return true
    return name === 'from' && ts.isIdentifier(target) && target.text === 'Iterator'
}

/** The member a callee names, `x.name` or `x['name']`; undefined for any other callee. */
function memberName(callee: ts.Expression): string | undefined {
    if (ts.isPropertyAccessExpression(callee)) return callee.name.text
    if (ts.isElementAccessExpression(callee) && ts.isStringLiteralLike(callee.argumentExpression)) {
        return callee.argumentExpression.text
    }
    return undefined
}

/** `Global.member` (or `Global['member']`), where `Global` is not declared or imported in this file. */
function isGlobalMember(src: Source, callee: ts.Expression, global: string, member: string): boolean {
    if (memberName(callee) !== member) return false
    const target = unwrap((callee as ts.PropertyAccessExpression | ts.ElementAccessExpression).expression)
    return ts.isIdentifier(target) && target.text === global && declarationOf(src, target) === undefined
}

/** Globals that take a function and never hand its failure back: they run it later, or not at all. */
const DETACHING_GLOBALS: ReadonlySet<string> = new Set([
    'queueMicrotask',
    'requestAnimationFrame',
    'requestIdleCallback',
    'setImmediate',
    'setInterval',
    'setTimeout',
])

/**
 * Methods, by name on any receiver, whose function argument's failure never comes out of the call's result: a
 * `.catch` handler runs only if the promise rejects, a `.finally` one after it has settled, and a listener when
 * an event fires.
 */
const DETACHING_METHODS: ReadonlySet<string> = new Set([
    'addEventListener',
    'addListener',
    'catch',
    'finally',
    'on',
    'once',
    'prependListener',
    'prependOnceListener',
])

/**
 * A callee known not to carry the failure of a function handed to it out of its own result, awaited or not: a
 * timer or microtask (`setTimeout`, `queueMicrotask`, `process.nextTick`), `Promise.resolve`, which never calls a
 * function it is given, or a `.catch`, `.finally` or listener method (DETACHING_METHODS). Every other callee that
 * is neither same-file nor an iteration method is trusted when its result is settled (see the header).
 */
function neverCarriesFailure(src: Source, callee: ts.Expression): boolean {
    if (ts.isIdentifier(callee)) {
        const decl = declarationOf(src, callee)
        if (decl === undefined) return DETACHING_GLOBALS.has(callee.text)
        const imported = valueImportOf(decl)
        if (imported?.kind !== 'named') return false
        // Next's `after` runs its callback once the response has been sent; Node's timers module exports the timers.
        if (imported.module === 'next/server') return imported.name === 'after' || imported.name === 'unstable_after'
        return TIMER_MODULES.has(imported.module) && DETACHING_GLOBALS.has(imported.name)
    }
    const name = memberName(callee)
    if (name !== undefined && DETACHING_METHODS.has(name)) return true
    // `globalThis.setTimeout`, `self.queueMicrotask`, `window.setTimeout`, and `timers.setTimeout` through a namespace
    // import of Node's timers module.
    if (name !== undefined && DETACHING_GLOBALS.has(name)) {
        const target = unwrap((callee as ts.PropertyAccessExpression | ts.ElementAccessExpression).expression)
        if (ts.isIdentifier(target)) {
            const decl = declarationOf(src, target)
            if (decl === undefined) return GLOBAL_OBJECTS.has(target.text)
            const imported = valueImportOf(decl)
            if (imported?.kind === 'namespace' && TIMER_MODULES.has(imported.module)) return true
        }
    }
    return isGlobalMember(src, callee, 'process', 'nextTick') || isGlobalMember(src, callee, 'Promise', 'resolve')
}

/** Node's modules that export the timer functions under their global names. */
const TIMER_MODULES: ReadonlySet<string> = new Set(['timers', 'node:timers'])

/** The names the global object goes by. */
const GLOBAL_OBJECTS: ReadonlySet<string> = new Set(['globalThis', 'self', 'window'])

/**
 * The `Promise.all(…)` call `node` is the first argument of (through parentheses and type assertions), when
 * `Promise` is the global; undefined otherwise.
 */
function promiseAllOf(src: Source, node: ts.CallExpression | ts.NewExpression): ts.CallExpression | undefined {
    let child: ts.Node = node
    let parent: ts.Node = node.parent
    while (
        ts.isParenthesizedExpression(parent) ||
        ts.isAsExpression(parent) ||
        ts.isSatisfiesExpression(parent) ||
        ts.isNonNullExpression(parent) ||
        ts.isTypeAssertionExpression(parent)
    ) {
        child = parent
        parent = parent.parent
    }
    if (!ts.isCallExpression(parent) || parent.arguments[0] !== child) return undefined
    return isGlobalMember(src, unwrap(parent.expression), 'Promise', 'all') ? parent : undefined
}

/** The variable declaration a declared name belongs to, through destructuring; undefined for a parameter. */
function variableOf(decl: ts.Declaration): ts.VariableDeclaration | undefined {
    let node: ts.Node = decl
    while (ts.isBindingElement(node) || ts.isObjectBindingPattern(node) || ts.isArrayBindingPattern(node)) {
        node = node.parent
    }
    return ts.isVariableDeclaration(node) ? node : undefined
}

/**
 * Whether `block` has a way out of itself other than falling off its end or throwing: a `break` or `continue` whose
 * target is outside it, and with `returns`, a `return`. Nested functions are not looked into.
 */
function leavesBlock(block: ts.Block, returns: boolean): boolean {
    let found = false
    const walk = (node: ts.Node, labels: readonly string[], loops: number, switches: number): void => {
        if (found || ts.isFunctionLike(node) || ts.isClassLike(node)) return
        if (ts.isReturnStatement(node)) {
            if (returns) found = true
        } else if (ts.isBreakStatement(node) || ts.isContinueStatement(node)) {
            if (node.label) found = !labels.includes(node.label.text)
            else found = ts.isBreakStatement(node) ? loops + switches === 0 : loops === 0
            if (found) return
        }
        const inner = ts.isLabeledStatement(node) ? [...labels, node.label.text] : labels
        const loop = ts.isIterationStatement(node, false) ? 1 : 0
        const swtch = ts.isSwitchStatement(node) ? 1 : 0
        ts.forEachChild(node, (child) => walk(child, inner, loops + loop, switches + swtch))
    }
    walk(block, [], 0, 0)
    return found
}

/**
 * What happens to the value of `call` on the spot: it is `await`ed, or returned from the function it sits in (by
 * `return`, or as an arrow's expression body). On the way it may pass through parentheses, a type assertion
 * (`as`, `satisfies`, `!`, `<T>`), a ternary's arm, the right of `&&`, `||`, `??` or a comma, or the left of `||` or
 * `??` (a promise is truthy and never nullish, so it is their value), which hand it on. Anything else (a statement
 * of its own, `void`, a variable, an argument, a `.then`) leaves its promise floating, as far as the scan can see.
 */
function settledBy(call: ts.Expression): 'await' | 'return' | undefined {
    let node: ts.Node = call
    for (;;) {
        const parent: ts.Node = node.parent
        const operator = ts.isBinaryExpression(parent) ? parent.operatorToken.kind : undefined
        if (
            ts.isParenthesizedExpression(parent) ||
            ts.isAsExpression(parent) ||
            ts.isSatisfiesExpression(parent) ||
            ts.isNonNullExpression(parent) ||
            ts.isTypeAssertionExpression(parent) ||
            (ts.isConditionalExpression(parent) && parent.condition !== node) ||
            (ts.isBinaryExpression(parent) &&
                parent.right === node &&
                operator !== undefined &&
                (isShortCircuit(operator) || operator === ts.SyntaxKind.CommaToken)) ||
            (ts.isBinaryExpression(parent) &&
                parent.left === node &&
                (operator === ts.SyntaxKind.BarBarToken || operator === ts.SyntaxKind.QuestionQuestionToken))
        ) {
            node = parent
            continue
        }
        if (ts.isAwaitExpression(parent)) return 'await'
        if (ts.isReturnStatement(parent)) return 'return'
        if (ts.isArrowFunction(parent) && parent.body === node) return 'return'
        return undefined
    }
}

// ---------------------------------------------------------------------------------------------------------
// Helpers over the syntax tree.
// ---------------------------------------------------------------------------------------------------------

function exportsOf(src: Source): { named: Map<string, Binding>; stars: string[] } {
    const named = new Map<string, Binding>()
    const stars: string[] = []
    for (const statement of src.sf.statements) {
        if (ts.isExportDeclaration(statement)) {
            if (statement.isTypeOnly) continue
            const specifier =
                statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)
                    ? statement.moduleSpecifier.text
                    : undefined
            const clause = statement.exportClause
            if (!clause) {
                if (specifier !== undefined) stars.push(specifier)
            } else if (ts.isNamespaceExport(clause)) {
                named.set(exportNameText(clause.name), {
                    kind: 'refused',
                    reason: 'a namespace re-export (`export * as …`) is not a handler',
                })
            } else {
                for (const element of clause.elements) {
                    if (element.isTypeOnly) continue
                    const exported = exportNameText(element.name)
                    if (specifier !== undefined) {
                        named.set(exported, {
                            kind: 'module',
                            src,
                            specifier,
                            name: exportNameText(element.propertyName ?? element.name),
                        })
                    } else {
                        const decl = preferBody(src.checker.getExportSpecifierLocalTargetSymbol(element)?.declarations)
                        named.set(
                            exported,
                            decl
                                ? bindingOfDeclaration(src, decl)
                                : { kind: 'refused', reason: `\`${exported}\` is not declared in this file` },
                        )
                    }
                }
            }
            continue
        }
        if (ts.isExportAssignment(statement)) {
            // `export default <expression>`. (`export =` is CommonJS: the file was refused when it loaded.)
            if (!statement.isExportEquals) named.set('default', { kind: 'decl', src, decl: statement })
            continue
        }
        if (!hasModifier(statement, ts.SyntaxKind.ExportKeyword)) continue
        const isDefault = hasModifier(statement, ts.SyntaxKind.DefaultKeyword)
        if (ts.isFunctionDeclaration(statement) && (statement.name || isDefault)) {
            const name = isDefault ? 'default' : statement.name!.text
            // An overload signature has no body; the implementation is the handler.
            if (statement.body || !named.has(name)) named.set(name, { kind: 'decl', src, decl: statement })
        } else if (isDefault) {
            if (ts.isClassDeclaration(statement)) named.set('default', { kind: 'decl', src, decl: statement })
        } else if (ts.isVariableStatement(statement)) {
            for (const decl of statement.declarationList.declarations) {
                if (ts.isIdentifier(decl.name)) named.set(decl.name.text, { kind: 'decl', src, decl })
                else {
                    for (const name of boundNames(decl.name)) {
                        named.set(name, {
                            kind: 'refused',
                            reason: `\`${name}\` is destructured out of another value, which the scan cannot follow`,
                        })
                    }
                }
            }
        } else if (ts.isImportEqualsDeclaration(statement)) {
            named.set(statement.name.text, { kind: 'refused', reason: '`export import … =` is not followed' })
        } else if (
            (ts.isClassDeclaration(statement) ||
                ts.isEnumDeclaration(statement) ||
                ts.isModuleDeclaration(statement)) &&
            statement.name &&
            ts.isIdentifier(statement.name)
        ) {
            named.set(statement.name.text, { kind: 'decl', src, decl: statement })
        }
    }
    return { named, stars }
}

function bindingOfDeclaration(src: Source, decl: ts.Declaration): Binding {
    if (ts.isImportSpecifier(decl) || ts.isImportClause(decl) || ts.isNamespaceImport(decl)) {
        const imported = valueImportOf(decl)
        if (!imported) return { kind: 'refused', reason: 'the handler is a type-only import' }
        if (imported.kind === 'namespace') return { kind: 'refused', reason: 'a namespace import is not a handler' }
        return { kind: 'module', src, specifier: imported.module, name: imported.name }
    }
    return { kind: 'decl', src, decl }
}

type ValueImport = { kind: 'named'; module: string; name: string } | { kind: 'namespace'; module: string }

/**
 * What a declaration imports, when it is a VALUE import of an `import` statement: not `import type`, not
 * `import { type x }`, not a JSDoc `@import` (whose parent chain is a comment's, not an import's).
 */
function valueImportOf(decl: ts.Declaration | undefined): ValueImport | undefined {
    if (!decl) return undefined
    let clause: ts.ImportClause
    if (ts.isImportSpecifier(decl)) {
        if (decl.isTypeOnly) return undefined
        clause = decl.parent.parent
    } else if (ts.isNamespaceImport(decl)) clause = decl.parent
    else if (ts.isImportClause(decl)) clause = decl
    else return undefined
    const statement = clause.parent
    if (clause.isTypeOnly || !ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) {
        return undefined
    }
    const from = statement.moduleSpecifier.text
    if (ts.isImportSpecifier(decl)) {
        return { kind: 'named', module: from, name: exportNameText(decl.propertyName ?? decl.name) }
    }
    if (ts.isNamespaceImport(decl)) return { kind: 'namespace', module: from }
    return { kind: 'named', module: from, name: 'default' }
}

/**
 * The dotted name a gate is matched against (`auth.updateProfile`), or undefined when the name's head is not a
 * value import that keeps the name it is exported under. A named import counts under its exported name only, so
 * `import { identity as withWebhookSecret }` is not the guard. A namespace import's head is dropped, so
 * `respond.withWebhookSecret` reads as `withWebhookSecret`. A default import has no exported name to check and
 * counts under its local one.
 *
 * WHICH module exports the name is not checked: an app may re-export SSSB's `isSimulated` from its own module, and
 * the webhook wrappers are the app's. `withServiceCaller` is an exception, pinned to SSSB's file (`wrapperName`,
 * `isKitServiceCaller`), and so is every framework `calls` gate's callee (`KitCallee`, `RootScanner.kitCallKey`).
 * Elsewhere a module that exports a fake under the real name passes. The scan catches a route that lost its gate; it
 * does not stand against one written to fool it (ADR-0012).
 */
function gateName(src: Source, callee: ts.Expression): string | undefined {
    const members: string[] = []
    let head = unwrap(callee)
    while (ts.isPropertyAccessExpression(head)) {
        if (!ts.isIdentifier(head.name)) return undefined
        members.unshift(head.name.text)
        head = unwrap(head.expression)
    }
    if (!ts.isIdentifier(head)) return undefined
    const imported = valueImportOf(declarationOf(src, head))
    if (!imported) return undefined
    if (imported.kind === 'namespace') return members.length > 0 ? members.join('.') : undefined
    if (imported.name !== 'default' && imported.name !== head.text) return undefined
    return [head.text, ...members].join('.')
}

function boundNames(pattern: ts.BindingName): string[] {
    if (ts.isIdentifier(pattern)) return [pattern.text]
    return pattern.elements.flatMap((element) => (ts.isOmittedExpression(element) ? [] : boundNames(element.name)))
}

function exportNameText(name: ts.ModuleExportName): string {
    return name.text
}

function hasModifier(node: ts.Node, kind: ts.SyntaxKind): boolean {
    return ts.canHaveModifiers(node) && (ts.getModifiers(node) ?? []).some((m) => m.kind === kind)
}

/** An overloaded function has a declaration per signature; the one with a body is the function. */
function preferBody(declarations: readonly ts.Declaration[] | undefined): ts.Declaration | undefined {
    return declarations?.find((d) => ts.isFunctionDeclaration(d) && d.body !== undefined) ?? declarations?.[0]
}

function declarationOf(src: Source, id: ts.Identifier): ts.Declaration | undefined {
    return preferBody(src.checker.getSymbolAtLocation(id)?.declarations)
}

function isConst(decl: ts.VariableDeclaration): boolean {
    return (ts.getCombinedNodeFlags(decl) & ts.NodeFlags.Const) !== 0
}

/**
 * A function declared twice in one scope, or also declared as a `var` (`function check() {…} function check() {}`,
 * `var check = …`): TypeScript rejects both, but nothing typechecks a route.js, and at run time the LAST one is what
 * the name holds. An overload signature has no body and is not a second declaration.
 */
function isRedeclared(decl: ts.FunctionDeclaration): boolean {
    // Read from the syntax, not the binder: in a JS file the binder gives `function check` and `var check` separate
    // symbols, and an exported function its own export symbol, so neither shows as a second declaration there.
    // The scope is the block that holds the declaration: a module is strict code, where a function declared in a
    // block belongs to that block. A `var` anywhere inside it (outside nested functions) hoists past it and is the
    // same name.
    const name = decl.name?.text
    if (name === undefined) return false
    const scope: ts.Node = decl.parent
    let count = 0
    const walk = (node: ts.Node): void => {
        if (node !== scope && (ts.isFunctionLike(node) || ts.isClassLike(node))) {
            // A nested function's NAME belongs to this scope; nothing inside it does.
            if (ts.isFunctionDeclaration(node) && node.body !== undefined && node.name?.text === name) count++
            return
        }
        if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name) count++
        ts.forEachChild(node, walk)
    }
    walk(scope)
    return count > 1
}

function isReassigned(src: Source, decl: ts.FunctionDeclaration): boolean {
    const symbol = decl.name ? src.checker.getSymbolAtLocation(decl.name) : undefined
    return symbol !== undefined && src.reassigned.has(symbol)
}

/**
 * Every symbol the file writes to by name: an assignment or compound assignment, including each name in a
 * destructuring target (`[POST] = …`, `({ open: POST } = …)`), a `for (x of …)`/`for (x in …)` target, and `++`/`--`.
 */
function reassignedSymbols(sf: ts.SourceFile, checker: ts.TypeChecker): Set<ts.Symbol> {
    const out = new Set<ts.Symbol>()
    const mark = (target: ts.Expression): void => {
        const e = unwrap(target)
        if (ts.isIdentifier(e)) {
            const symbol = checker.getSymbolAtLocation(e)
            if (symbol) out.add(symbol)
        } else if (ts.isArrayLiteralExpression(e)) {
            for (const element of e.elements) mark(ts.isSpreadElement(element) ? element.expression : element)
        } else if (ts.isObjectLiteralExpression(e)) {
            for (const property of e.properties) {
                if (ts.isPropertyAssignment(property)) mark(property.initializer)
                else if (ts.isShorthandPropertyAssignment(property)) {
                    // The name's own symbol is the object property; the variable written is this one.
                    const symbol = checker.getShorthandAssignmentValueSymbol(property)
                    if (symbol) out.add(symbol)
                } else if (ts.isSpreadAssignment(property)) mark(property.expression)
            }
        }
        // A default inside a target (`[POST = x] = …`) is an assignment expression itself; the walk marks it.
    }
    const walk = (node: ts.Node): void => {
        if (
            ts.isBinaryExpression(node) &&
            node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
            node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
        ) {
            mark(node.left)
        } else if (
            (ts.isForOfStatement(node) || ts.isForInStatement(node)) &&
            !ts.isVariableDeclarationList(node.initializer)
        ) {
            mark(node.initializer)
        } else if (
            (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
            (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken)
        ) {
            mark(node.operand)
        }
        ts.forEachChild(node, walk)
    }
    walk(sf)
    return out
}

function isFunctionLiteral(node: ts.Node): node is ts.ArrowFunction | ts.FunctionExpression {
    return ts.isArrowFunction(node) || ts.isFunctionExpression(node)
}

/** Strips parentheses and type-only wrappers (`as`, `satisfies`, `!`, `<T>x`). */
function unwrap(e: ts.Expression): ts.Expression {
    while (
        ts.isParenthesizedExpression(e) ||
        ts.isAsExpression(e) ||
        ts.isSatisfiesExpression(e) ||
        ts.isNonNullExpression(e) ||
        ts.isTypeAssertionExpression(e)
    ) {
        e = e.expression
    }
    return e
}

/** `auth.updateProfile` for that callee; undefined for anything that is not a plain dotted name. */
function dottedName(e: ts.Expression): string | undefined {
    const node = unwrap(e)
    if (ts.isIdentifier(node)) return node.text
    if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.name)) {
        const head = dottedName(node.expression)
        return head === undefined ? undefined : `${head}.${node.name.text}`
    }
    return undefined
}

/** The `const` initializer an identifier is bound to, followed a few names deep; undefined if it is not one. */
function constInitializer(src: Source, e: ts.Expression, depth: number): ts.Expression | undefined {
    if (!ts.isIdentifier(e) || depth >= 4) return undefined
    const decl = declarationOf(src, e)
    if (decl && ts.isVariableDeclaration(decl) && isConst(decl) && decl.initializer && ts.isIdentifier(decl.name)) {
        return decl.initializer
    }
    return undefined
}

/**
 * The truthiness of a condition the scan can decide without running anything, or undefined. Literals,
 * `!`, `void`, and a `const` bound to one of those (to a depth of a few names); nothing else.
 */
function constantTruth(src: Source, expression: ts.Expression, depth = 0): boolean | undefined {
    const e = unwrap(expression)
    switch (e.kind) {
        case ts.SyntaxKind.TrueKeyword:
            return true
        case ts.SyntaxKind.FalseKeyword:
        case ts.SyntaxKind.NullKeyword:
            return false
        case ts.SyntaxKind.VoidExpression:
            return false
    }
    if (ts.isNumericLiteral(e)) return Number(e.text) !== 0
    if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return e.text !== ''
    if (ts.isPrefixUnaryExpression(e) && e.operator === ts.SyntaxKind.ExclamationToken) {
        const inner = constantTruth(src, e.operand, depth)
        return inner === undefined ? undefined : !inner
    }
    if (ts.isIdentifier(e)) {
        if (e.text === 'undefined' && !declarationOf(src, e)) return false
        const init = constInitializer(src, e, depth)
        return init === undefined ? undefined : constantTruth(src, init, depth + 1)
    }
    return undefined
}

/** Whether the value is a constant known not to be null or undefined (so `??` never reaches its right side). */
function constantlyNonNullish(src: Source, expression: ts.Expression, depth = 0): boolean {
    const e = unwrap(expression)
    if (e.kind === ts.SyntaxKind.NullKeyword || e.kind === ts.SyntaxKind.VoidExpression) return false
    if (ts.isIdentifier(e)) {
        const init = constInitializer(src, e, depth)
        return init !== undefined && constantlyNonNullish(src, init, depth + 1)
    }
    return constantTruth(src, e) !== undefined
}

/** Whether the value is a constant known to be null or undefined: `null`, `void …`, `undefined`, or a const of one. */
function constantlyNullish(src: Source, expression: ts.Expression, depth = 0): boolean {
    const e = unwrap(expression)
    if (e.kind === ts.SyntaxKind.NullKeyword || e.kind === ts.SyntaxKind.VoidExpression) return true
    if (!ts.isIdentifier(e)) return false
    if (e.text === 'undefined' && !declarationOf(src, e)) return true
    const init = constInitializer(src, e, depth)
    return init !== undefined && constantlyNullish(src, init, depth + 1)
}

/** A call in an optional chain (`a?.(…)`, `a?.b(…)`, `a?.b.c(…)`) whose optional link's receiver is constantly nullish. */
function shortCircuitsOnConstant(src: Source, node: ts.CallExpression | ts.NewExpression): boolean {
    let link: ts.Expression = node
    while (ts.isCallExpression(link) || ts.isPropertyAccessExpression(link) || ts.isElementAccessExpression(link)) {
        if (link.questionDotToken && constantlyNullish(src, link.expression)) return true
        link = unwrap(link.expression)
    }
    return false
}

function isShortCircuit(kind: ts.SyntaxKind): boolean {
    return (
        kind === ts.SyntaxKind.AmpersandAmpersandToken ||
        kind === ts.SyntaxKind.BarBarToken ||
        kind === ts.SyntaxKind.QuestionQuestionToken
    )
}

/** For `a && b`, `a || b` and `a ?? b`: whether a constant left side means `b` never runs. */
function rightIsDead(src: Source, node: ts.BinaryExpression): boolean {
    const kind = node.operatorToken.kind
    if (kind === ts.SyntaxKind.QuestionQuestionToken) return constantlyNonNullish(src, node.left)
    const left = constantTruth(src, node.left)
    if (left === undefined) return false
    return kind === ts.SyntaxKind.AmpersandAmpersandToken ? left === false : left === true
}

/**
 * Whether control never falls through `s` to the statement after it. `labels` are the labels `s` carries
 * (`a: b: { … }` carries both), so a `break` naming any of them counts as falling through.
 */
function alwaysExits(src: Source, s: ts.Statement, labels: readonly string[] = []): boolean {
    if (ts.isReturnStatement(s) || ts.isThrowStatement(s) || ts.isBreakStatement(s) || ts.isContinueStatement(s)) {
        return true
    }
    // A labeled block, `if` or `try` falls through after all when a `break` names its label.
    const named = (exits: boolean) => exits && (labels.length === 0 || !breaksOut(s, labels, false, false))
    if (ts.isBlock(s)) return named(s.statements.some((inner) => alwaysExits(src, inner)))
    if (ts.isIfStatement(s)) {
        const condition = constantTruth(src, s.expression)
        if (condition === true) return named(alwaysExits(src, s.thenStatement))
        if (condition === false) return named(s.elseStatement !== undefined && alwaysExits(src, s.elseStatement))
        return named(
            s.elseStatement !== undefined && alwaysExits(src, s.thenStatement) && alwaysExits(src, s.elseStatement),
        )
    }
    if (ts.isTryStatement(s)) {
        if (s.finallyBlock && alwaysExits(src, s.finallyBlock)) return named(true)
        return named(alwaysExits(src, s.tryBlock) && (!s.catchClause || alwaysExits(src, s.catchClause.block)))
    }
    if (ts.isLabeledStatement(s)) return alwaysExits(src, s.statement, [...labels, s.label.text])
    // A loop that only a `break` can leave: `while (true)`, `for (;;)`, `for (; true;)`.
    if (ts.isWhileStatement(s) || ts.isForStatement(s)) {
        const condition = ts.isWhileStatement(s) ? s.expression : s.condition
        const forever = condition === undefined || constantTruth(src, condition) === true
        return forever && !breaksOut(s.statement, labels, true, false)
    }
    if (ts.isDoStatement(s)) {
        if (alwaysExits(src, s.statement) && !breaksOut(s.statement, labels, true, true)) return true
        return constantTruth(src, s.expression) === true && !breaksOut(s.statement, labels, true, false)
    }
    // A switch with a default that nothing breaks out of: control leaves only through the last clause's end.
    if (ts.isSwitchStatement(s)) {
        const clauses = s.caseBlock.clauses
        const last = clauses[clauses.length - 1]
        return (
            clauses.some(ts.isDefaultClause) &&
            last !== undefined &&
            last.statements.some((inner) => alwaysExits(src, inner)) &&
            !breaksOut(s.caseBlock, labels, true, false)
        )
    }
    return false
}

/** The labels a statement carries: those of the labeled statements directly around it. */
function labelsOf(s: ts.Statement): string[] {
    const labels: string[] = []
    for (let parent = s.parent; ts.isLabeledStatement(parent); parent = parent.parent) labels.push(parent.label.text)
    return labels
}

/**
 * Whether a `do` or `for` loop's body can reach the end of an iteration, where the `do` condition or the `for`
 * incrementor runs: it falls through, or a `continue` aims at this loop. A body that always returns never does.
 */
function reachesLoopEnd(src: Source, loop: ts.DoStatement | ts.ForStatement): boolean {
    return !alwaysExits(src, loop.statement) || breaksOut(loop.statement, labelsOf(loop), false, true)
}

/**
 * Whether `body` holds a jump that lands just after the statement it belongs to: a `break` naming one of
 * `labels`; with `unlabeled`, a bare `break` not inside a nested loop or switch; with `continues`, a bare
 * `continue` not inside a nested loop, or one naming one of `labels` (a loop's continue goes to its end, then on).
 */
function breaksOut(body: ts.Node, labels: readonly string[], unlabeled: boolean, continues: boolean): boolean {
    let found = false
    const walk = (node: ts.Node, loops: number, switches: number): void => {
        if (found || ts.isFunctionLike(node) || ts.isClassLike(node)) return
        if (ts.isBreakStatement(node)) {
            if (node.label ? labels.includes(node.label.text) : unlabeled && loops + switches === 0) found = true
            return
        }
        if (ts.isContinueStatement(node)) {
            if (continues && (node.label ? labels.includes(node.label.text) : loops === 0)) found = true
            return
        }
        const loop = ts.isIterationStatement(node, false) ? 1 : 0
        const swtch = ts.isSwitchStatement(node) ? 1 : 0
        ts.forEachChild(node, (child) => walk(child, loops + loop, switches + swtch))
    }
    walk(body, 0, 0)
    return found
}

/**
 * The handler's first statement is `if (!isSimulated) <branch>` with `isSimulated` imported under that name, the
 * branch does nothing but return or throw a response built from literals, and nothing runs before it (no
 * parameter default or destructuring), so in real mode the handler does nothing at all.
 */
function opensWithSimulated404(src: Source, fn: ts.FunctionLikeDeclaration): boolean {
    if (!fn.body || !ts.isBlock(fn.body)) return false
    if (!fn.parameters.every(runsNothing)) return false
    if (assignsGateGlobal(src.sf)) return false
    // A directive prologue (`'use strict'`) runs nothing, so the gate may follow it.
    const first = fn.body.statements.find((s) => !(ts.isExpressionStatement(s) && ts.isStringLiteral(s.expression)))
    if (!first || !ts.isIfStatement(first)) return false
    const condition = unwrap(first.expression)
    if (!ts.isPrefixUnaryExpression(condition) || condition.operator !== ts.SyntaxKind.ExclamationToken) return false
    if (gateName(src, condition.operand) !== 'isSimulated') return false
    return isInertExit(src, first.thenStatement)
}

/**
 * The globals a handler that reads nothing may name: values and constructors that hold no data of their own and reach
 * no module, network, file or process. Anything else declared nowhere in the file is out: `fetch` (an upstream
 * service's data), `process` (its environment, and `getBuiltinModule`), `require`, `eval`, `Function`, `Reflect`,
 * `globalThis` and its aliases, `arguments`, and any global another module declares (`declare global { var prisma }`).
 * Every `…Error` constructor is in too (`GLOBAL_ERROR`).
 */
const INERT_GLOBALS: ReadonlySet<string> = new Set([
    'AbortController',
    'Array',
    'BigInt',
    'Blob',
    'Boolean',
    'Date',
    'Headers',
    'Intl',
    'Infinity',
    'JSON',
    'Map',
    'Math',
    'NaN',
    'Number',
    'Object',
    'Promise',
    'RegExp',
    'Response',
    'Set',
    'String',
    'Symbol',
    'ReadableStream',
    'Request',
    'TextDecoder',
    'TextEncoder',
    'URL',
    'URLSearchParams',
    'WeakMap',
    'WeakSet',
    'console',
    'crypto',
    'atob',
    'btoa',
    'decodeURI',
    'decodeURIComponent',
    'encodeURI',
    'encodeURIComponent',
    'isFinite',
    'isNaN',
    'parseFloat',
    'parseInt',
    'structuredClone',
    'undefined',
])

/**
 * The imports a handler that reads nothing may name, by module and exported name: Next's `NextResponse` and
 * `next/navigation`'s `redirect`, `permanentRedirect` and `notFound`, which only build or throw a response, and SSSB's
 * run-mode constants, which a liveness probe reports.
 */
const INERT_IMPORTS: Readonly<Record<string, readonly string[]>> = {
    'next/server': ['NextResponse'],
    'next/navigation': ['notFound', 'permanentRedirect', 'redirect'],
    '@sssb/kit/adapters/index': ['appMode', 'isSimulated'],
}

/**
 * THE PAGE ALLOW-LIST (safeinsights/sssb#221): the named imports a PAGE's export may name, besides INERT_IMPORTS, and
 * still read nothing. Pages only: a route keeps INERT_IMPORTS alone. Each is a case nearly every page of an app on SSSB
 * has, and none carries org-scoped data. Refuse by default: an entry here is named with the case it serves, and the
 * decision log's 2026-11-27 entries for `fix/authz-pages` and `fix/review-page-shapes` list them. Anything else a page names (the seed, the simulated
 * world, a port, a data helper) authorizes, or is named by the app's own `reads-only` entry. A value of the page's own
 * file, and `auth` or `routing` used any other way than PAGE_MEMBERS lists, are refused outright: no entry can excuse
 * them.
 */
const PAGE_IMPORTS: Readonly<Record<string, readonly string[]>> = {
    // The catalog and the locale: what every page reads to render its copy in the request's language (a layout's
    // `getMessages` for NextIntlClientProvider is next-intl's own pattern). No data but the catalog and the locale.
    // `getLocale` is the request's locale itself, the value `setRequestLocale` set or the URL's segment gave.
    'next-intl/server': ['getLocale', 'getMessages', 'getTranslations', 'setRequestLocale'],
    // React's `use`, as next-intl's documented sync page unwraps its params (`const { locale } = use(params)`): it only
    // unwraps the promise or context it is handed, and that value's own names are judged where the page writes them.
    react: ['use'],
    // Not `headers` or `cookies` (`next/headers`): the request's headers carry its Cookie and Authorization, the
    // session's credential, which a page could render into its HTML. A page that reads them names them in its entry.
    // The locale layout's check that the URL's locale segment is one the app serves: a function of its two arguments.
    // `useTranslations` is the same catalog read, in a component that is not async.
    'next-intl': ['hasLocale', 'useTranslations'],
    // A UI ability check of the caller's OWN abilities in their active org, which never throws and decides what a page
    // offers, not what it reads (the routes behind each control authorize). Never a substitute for authorize(...).
    '@sssb/kit/authz/authorize': ['canInActiveOrg'],
    // The run mode beside `appMode` and `isSimulated`: whether the demo badge shows.
    '@sssb/kit/adapters/index': ['isDemoMode'],
    // The sign-in page's normaliser of the request's `returnTo`: a pure function of its argument.
    '@sssb/kit/core/same-origin-path': ['sameOriginPath'],
    // The locale layout's theme for the active tenant (ADR-0005): branding, not org data.
    '@sssb/kit/theme': ['getTenantTheme'],
    // The attributes Mantine's document shell spreads on <html>: constants.
    '@mantine/core': ['mantineHtmlProps'],
    // The request's Content-Security-Policy nonce, for the locale layout's own scripts (safeinsights/sssb#453): one
    // request header the app's proxy set, checked to be a nonce, and nothing else of the request (decision record
    // `docs/decisions/2026-12-18-csp-nonce.md`).
    '@sssb/kit/server-lib/csp-nonce': ['cspNonce'],
}

/** How a page may use an allowed member: call it (`auth.getCurrentUser()`), or read it (`routing.locales`). */
type MemberUse = 'call' | 'read'

/**
 * Named imports a PAGE may use only through the members listed, by module and exported name (safeinsights/sssb#221).
 * The object itself (passed along, aliased, spread, read whole) and every other member are refused outright, with no
 * name to excuse them, since what else it reaches may be org-scoped: `auth.listMembers` is a team's member list, the
 * leak safeinsights/sssb#259 found on a page. A `call` member counts only as the callee of a call.
 */
const PAGE_MEMBERS: Readonly<Record<string, Readonly<Record<string, Readonly<Record<string, MemberUse>>>>>> = {
    '@sssb/kit/adapters/index': {
        // The session: who the caller is (`getCurrentUser`, `requireUser`), where a signed-out one goes (`signInPath`),
        // why a signed-in one is refused (`refusal`, the sign-in page), who a caller whose session lacks a required
        // second factor is (`pendingSecondFactor`, the security page: their own name and factors, with nothing that
        // places them, so it can authorize nothing), and the orgs the caller belongs to (`listMyOrgs`, the header's org
        // switcher): the caller's own placements, not an org's data.
        auth: {
            getCurrentUser: 'call',
            listMyOrgs: 'call',
            pendingSecondFactor: 'call',
            refusal: 'call',
            requireUser: 'call',
            signInPath: 'call',
        },
    },
    // The locales the app serves, which the locale layout checks its segment against.
    '@sssb/kit/i18n/routing': { routing: { locales: 'read' } },
}

/** The names PAGE_MEMBERS allows only through members: never countable on a page, from any module. */
const MEMBER_NAMES: ReadonlySet<string> = new Set(
    Object.values(PAGE_MEMBERS).flatMap((objects) => Object.keys(objects)),
)

/** Why a page may not use `name` (one of MEMBER_NAMES) reached through `from` (another module, a namespace, import()). */
function memberSource(name: string, from: string): string {
    const owners = Object.entries(PAGE_MEMBERS)
        .filter(([, objects]) => Object.hasOwn(objects, name))
        .map(([module]) => module)
        .join(', ')
    return (
        `\`${name}\` is reached through ${from}, and a page may use \`${name}\` only as imported by name from ${owners}, ` +
        'through its listed members, since what else it reaches may be org-scoped; no exemption can list it'
    )
}

/** What the scanner resolves for a page's analysis: modules it may render, and default imports that are static assets. */
interface PageResolution {
    /** Whether the component exported as `name` (a namespace's whole module: undefined) from `specifier` renders out of sight. */
    renderable(specifier: string, name: string | undefined): boolean
    /** Whether a default import of `specifier` is a static asset. */
    asset(specifier: string): boolean
    /** Whether the export `name` of `specifier` is a Server Action the scan judges on its own (`isJudgedServerAction`). */
    serverAction(specifier: string, name: string): boolean
}

/** Whether `dir` is a directory (through a link); false when it is missing or a file. */
function isDirectory(dir: string): boolean {
    try {
        return statSync(dir).isDirectory()
    } catch {
        return false
    }
}

/** Whether `file` is a file (through a link); false when it is missing or a directory. */
function isFile(file: string): boolean {
    try {
        return statSync(file).isFile()
    } catch {
        return false
    }
}

/** `@sssb/kit`'s real package directory, resolved from `appDir` through its installed packages, or undefined. */
function kitPackageDir(appDir: string): string | undefined {
    const file = pinnedResolve(appDir, '@sssb/kit/package.json')
    return file === undefined ? undefined : path.dirname(file)
}

/**
 * How a spelled module is located from the app (safeinsights/sssb#478): TypeScript's resolver, from the app's
 * `package.json`, with these options alone. No tsconfig is read, so no `paths` entry or `baseUrl` moves it, and it does
 * not depend on the process running the scan, as `require.resolve` does (a loader such as `tsx` rewrites that through
 * the working directory's tsconfig). It finds what the app has installed: a `node_modules` at the app or above it,
 * and a package's `exports` map, and a package's own name from inside it.
 */
const PINNED_RESOLUTION: ts.CompilerOptions = {
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    allowJs: true,
    resolveJsonModule: true,
}

/** The real path (`canonicalPath`) of the file `specifier` resolves to from `appDir` (PINNED_RESOLUTION), or undefined. */
function pinnedResolve(appDir: string, specifier: string): string | undefined {
    // From the app's real directory, whose ancestors hold its installed packages, as Node walks them.
    const resolved = ts.resolveModuleName(
        specifier,
        path.join(canonicalPath(appDir) ?? appDir, 'package.json'),
        PINNED_RESOLUTION,
        ts.sys,
    ).resolvedModule
    return resolved === undefined ? undefined : canonicalPath(resolved.resolvedFileName)
}

const RELATIVE_SPECIFIER = /^\.\.?(?:\/|$)/

/** A bare specifier's package name: `@sssb/kit` for `@sssb/kit/authz/authorize`, `ui` for `ui/button`. */
function packageNameOf(specifier: string): string {
    const parts = specifier.split('/')
    return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]!
}

/**
 * The real path of the one file a relative `specifier`, written in `importer`, names by its own path: the file itself,
 * the TypeScript source a `.js`-family extension stands for, or the path with a source extension or an `index` added
 * (SOURCE_EXTENSIONS). Undefined where none or more than one exists (a bundler may pick either). A directory's
 * `package.json` is never read: its `types` could name one file and its `main` another.
 */
function lexicalFile(importer: string, specifier: string): string | undefined {
    const base = path.resolve(path.dirname(importer), specifier)
    // A directory's `package.json` would decide what a bundler loads from it (its `main`), not its `index`.
    if (isFile(path.join(base, 'package.json'))) return undefined
    const ext = path.extname(base)
    const stem = base.slice(0, base.length - ext.length)
    const candidates = SOURCE_EXTENSIONS.includes(ext)
        ? [base, ...(JS_SOURCES[ext] ?? []).map((ts) => stem + ts)]
        : [...SOURCE_EXTENSIONS.map((e) => base + e), ...SOURCE_EXTENSIONS.map((e) => path.join(base, `index${e}`))]
    const found = candidates.filter((file) => isFile(file))
    return found.length === 1 ? canonicalPath(found[0]!) : undefined
}

/** The TypeScript sources a `.js`-family extension in a specifier stands for, as TypeScript's resolver reads it. */
const JS_SOURCES: Readonly<Record<string, readonly string[]>> = {
    '.js': ['.ts', '.tsx'],
    '.jsx': ['.tsx'],
    '.mjs': ['.mts'],
    '.cjs': ['.cts'],
}

/** The directory of the nearest `package.json` at or above `file`'s directory: the package the file belongs to. */
function packageDirOf(file: string): string | undefined {
    for (let dir = path.dirname(file); ; dir = path.dirname(dir)) {
        if (isFile(path.join(dir, 'package.json'))) return dir
        if (path.dirname(dir) === dir) return undefined
    }
}

/**
 * Whether the module file `file` (a real path) is the app's own code: in a package whose directory holds the app, or
 * inside the app's real directory `appReal` but not installed there under a `node_modules`.
 */
function isAppsOwn(appReal: string, file: string): boolean {
    const owner = packageDirOf(file)
    if (owner !== undefined && isWithin(appReal, owner)) return true
    return isWithin(file, appReal) && !path.relative(appReal, file).split(path.sep).includes('node_modules')
}

/**
 * Whether the bare `specifier`, imported by `importer` (a real path), is answered from the package directory that holds
 * `target`: walking up from the importer as Node does, every `node_modules/<package>` met before that one must have no
 * `exports` map (which answers every subpath itself) and hold nothing the specifier's subpath could load (no file as
 * written or by a source extension, no directory), since a resolver may stop at a nearer one. False where the walk
 * never meets it.
 */
function installedFrom(importer: string, specifier: string, target: string): boolean {
    const name = packageNameOf(specifier)
    const sub = specifier.slice(name.length).replace(/^\//, '')
    const owner = packageDirOf(target)
    for (let dir = path.dirname(importer); ; dir = path.dirname(dir)) {
        const candidate = path.join(dir, 'node_modules', ...name.split('/'))
        if (isDirectory(candidate)) {
            if (canonicalPath(candidate) === owner) return true
            // A copy with an `exports` map answers every subpath itself: a resolver does not look past it.
            if (hasExportsMap(path.join(candidate, 'package.json'))) return false
            const base = path.join(candidate, sub)
            const loadable = sub === '' || isDirectory(base) || SOURCE_EXTENSIONS.some((ext) => isFile(base + ext))
            if (loadable || isFile(base)) return false
        }
        if (path.dirname(dir) === dir) return false
    }
}

/**
 * How many substitutions of the tsconfig `paths` entry that matches `specifier` (TypeScript's rule: an exact key, else
 * the wildcard key with the longest prefix) could load something: a file as written, with any extension a bundler
 * tries (`.mjs`, which TypeScript does not, among them), or a directory. Measured from `base` (`baseUrl`, else the
 * tsconfig's directory). 0 where none matches, or none loads (a catch-all `"*"` of ambient types, which falls through
 * to `node_modules`).
 */
function loadablePathsSubstitutions(options: ts.CompilerOptions, base: string, specifier: string): number {
    const paths = options.paths ?? {}
    let substitutions: readonly string[] = []
    let matched = ''
    if (Object.hasOwn(paths, specifier)) substitutions = paths[specifier]!
    else {
        let best = -1
        for (const [key, list] of Object.entries(paths)) {
            const star = key.indexOf('*')
            if (star < 0 || key.indexOf('*', star + 1) >= 0) continue
            const prefix = key.slice(0, star)
            const suffix = key.slice(star + 1)
            const fits =
                specifier.length >= prefix.length + suffix.length &&
                specifier.startsWith(prefix) &&
                specifier.endsWith(suffix)
            if (fits && prefix.length > best) {
                best = prefix.length
                substitutions = list
                matched = specifier.slice(prefix.length, specifier.length - suffix.length)
            }
        }
    }
    return substitutions.filter((substitution) => {
        const substituted = substitutePathsStar(substitution, matched)
        // One TypeScript reports as an error is counted as loadable: the scan cannot say what a bundler would make of it.
        if (substituted === undefined) return true
        const at = path.resolve(base, substituted)
        return isFile(at) || isDirectory(at) || [...SOURCE_EXTENSIONS, '.json'].some((ext) => isFile(at + ext))
    }).length
}

/** Whether the `package.json` at `file` has an `exports` field; true where it exists and does not parse. */
function hasExportsMap(file: string): boolean {
    if (!isFile(file)) return false
    try {
        const manifest: unknown = JSON.parse(readFileSync(file, 'utf8'))
        return typeof manifest !== 'object' || manifest === null || 'exports' in manifest
    } catch {
        return true
    }
}

/**
 * A tsconfig `paths` substitution with the specifier's wildcard part put in for its `*`, as TypeScript and Next's
 * webpack do it: by `String.replace`, so a `$&` or `$$` in the captured part is read as a replacement pattern there
 * too, and the scan names the file they load. A substitution with more than one `*` is an error to TypeScript (TS5062,
 * though it still resolves with the first), so the scan takes it as no substitution at all: undefined.
 */
export function substitutePathsStar(substitution: string, captured: string): string | undefined {
    const stars = substitution.split('*').length - 1
    if (stars > 1) return undefined
    // Global, though there is at most one: the same replacement, and plainly every `*`.
    return substitution.replace(/\*/g, captured)
}

/** Whether `inner` is `outer` or inside it. */
function isWithin(inner: string, outer: string): boolean {
    return inner === outer || inner.startsWith(outer.endsWith(path.sep) ? outer : outer + path.sep)
}

/**
 * Why `authorize` can count in no handler of the app at `appDir`, or undefined when it can (safeinsights/sssb#478):
 * `@sssb/kit/authz/authorize` does not resolve from it through its installed packages (`pinnedResolve`), resolves to
 * the app's own code (`isAppsOwn`), or the app's `tsconfig` sends that name to another file. Every handler then fails
 * for want of `authorize` (or every one that imports it by that name); this says why once.
 */
export function kitResolutionProblem(appDir: string, tsconfig?: string): string | undefined {
    const spelled = '@sssb/kit/authz/authorize'
    const file = pinnedResolve(appDir, spelled)
    if (file === undefined) {
        return (
            `${spelled} does not resolve from the app's directory through its installed packages, so the ` +
            `authorization scan finds no \`authorize\` anywhere: install @sssb/kit in the app (a tsconfig \`paths\` ` +
            `entry does not count)`
        )
    }
    if (isAppsOwn(canonicalPath(appDir) ?? appDir, file)) {
        return (
            `${spelled} resolves to the app's own code (${file}), so the authorization scan counts no \`authorize\` ` +
            `in it: give the app a package name of its own and install @sssb/kit beside it`
        )
    }
    if (tsconfig !== undefined) {
        // What the app's own code gets when it imports the module by that name, through its tsconfig's `paths`.
        const options = readCompilerOptions(tsconfig)
        const importer = path.join(appDir, 'src', 'app', 'page.tsx')
        const resolved = ts.resolveModuleName(spelled, importer, options, ts.sys).resolvedModule
        const imported = resolved === undefined ? undefined : canonicalPath(resolved.resolvedFileName)
        if (imported !== undefined && imported !== file) {
            return (
                `the app's ${path.basename(tsconfig)} sends ${spelled} to ${imported}, not to the installed kit's ` +
                `${file}, so the authorization scan counts no \`authorize\` imported by that name: remove the \`paths\` ` +
                `entry, or point it at the installed kit's own files`
            )
        }
    }
    return undefined
}

/** The extensions a page may default-import as a static asset (checked on the resolved file too: `isStaticAsset`). */
const STATIC_ASSET = /\.(?:css|scss|png|jpe?g|gif|svg|webp|avif|ico)$/

/** Member names that lead from any value to the `Function` constructor or a prototype the scan cannot see. */
const ESCAPE_MEMBERS: ReadonlySet<string> = new Set(['constructor', '__proto__'])

/**
 * READS NOTHING (`HandlerFacts.readsNothing`): whether a handler reads nothing it could have to authorize, computed by
 * `outsideNamesOf` below (it reads nothing when that set is empty). Its whole text is read LEXICALLY, not along a path
 * (parameters, nested functions and dead branches included), and every name it refers to that is declared outside it
 * must be one of:
 *
 * - a global in INERT_GLOBALS (`Response`, `new Date`, `URL`, `JSON`), which the file does not assign to;
 * - an import INERT_IMPORTS names, imported under its exported name (`NextResponse`, `appMode`);
 * - a `const` of this file bound to a primitive literal (`isPrimitiveLiteral`: `const ALLOW = 'GET'`); an object or
 *   array is not one, since the file can fill it.
 *
 * So the only data in reach is those, literals, and the handler's own parameters (the request), and any method may be
 * called on them: `new URL(request.url).searchParams.get('x')` and `await request.json()` read the request, not a
 * port, the database or a helper. Out, whatever the name: an import (a helper, a port, a lazy query, a cache object,
 * a component, a tag), a function of this file, `fetch`, `process`, `arguments`; a dynamic `import()`, `import.meta`;
 * a `.constructor` or `.__proto__` member (`Object.constructor('…')` is `Function`); a class (its heritage and members
 * run code the handler does not show) and a `using` declaration (its disposer runs).
 *
 * A PAGE's export (`page`, safeinsights/sssb#221) may also name, and still read nothing:
 *
 * - an import PAGE_IMPORTS names, under its exported name (`setRequestLocale`, `canInActiveOrg`);
 * - an import PAGE_MEMBERS names, only through a listed member (`auth.getCurrentUser()`, `routing.locales`): the import
 *   used any other way (`auth.listMembers`, `auth` passed along) is refused outright, whatever an exemption lists;
 * - an imported component it only RENDERS: a reference that is a JSX tag's name (`<DashboardGlue … />`, `<UI.Card>`),
 *   by any import, named, default or namespace, when its module is a client one or a package's (`renderable`). What
 *   it does is out of sight, as an imported helper's is; a server component of the app's own, which may load its own
 *   data, is counted under its name, so a page loads its data itself and authorizes there;
 * - a default import of a static asset (`styles` from `./page.module.css`, an image's URL);
 * - an imported Server Action it only hands on, the whole value of a JSX attribute (`<form action={saveItem}>`), when
 *   the scan judges it as one (`serverAction`: its declaring module is a `'use server'` file under the app's `src`, or
 *   its function's body opens with `'use server'`); called, or used any other way, it is counted;
 * - a component of its OWN file that it only renders (a function declared once and never reassigned, or a `const`
 *   bound to a function literal): its text is read as part of the page, by these same rules, once each;
 * - a module it loads with `import()` only to render what it takes from it, the one shape the app guide gives a real
 *   adapter's component: `const { RealUserMenu } = await import('…')`, or one element of an awaited global
 *   `Promise.all([...])` destructured the same way, every name a plain one kept under its exported name, each
 *   referred to only as a JSX tag's name, from a client module or a package (from the app's own server module, the
 *   name is counted). Any other `import()` is refused, as for a route;
 * - never a name PAGE_MEMBERS allows through members (`auth`, `routing`) any other way, from any module, as a JSX tag
 *   or a namespace's member included: it is refused, never counted, so no `reads-only` entry can list it.
 *
 * What it does not see: a member read through a computed key the scan cannot evaluate (`request[key]`). Like a gate,
 * it proves the KIND of handler, one that names nothing but inert values and its request, not that no data can reach
 * it (ADR-0012).
 *
 * The names from outside `fn` that it refers to and that are not inert (`readsNothing`'s allow-list), or null when it
 * does something no name can excuse: names a global off the allow-list (`fetch`, `process`), names an import under
 * another name than its exported one or a whole namespace, or uses a class, `import()`, `import.meta`, `using` or a
 * `constructor`/`__proto__` member, or names a value of the route's own file (other than a primitive const). An import
 * counts by its exported name (a default import cannot). What a `reads-only` gate (`Gate`) matches against: a read that names
 * nothing outside it but inert values and the names the gate lists.
 */
function outsideNamesOf(
    src: Source,
    fn: ts.FunctionLikeDeclaration,
    /** For a page's export: what the scanner resolves for it (`PageResolution`). */
    pageResolution?: PageResolution,
):
    | { names: ReadonlySet<string>; sources: ReadonlyMap<string, ReadonlySet<string>>; refusal: null }
    | { names: null; sources: null; refusal: string } {
    const { checker, sf } = src
    const page = pageResolution !== undefined
    const within = (node: ts.Node, root: ts.Node) => node.getStart(sf) >= root.getStart(sf) && node.end <= root.end
    const assigned = new Map<string, boolean>()
    const assignedGlobal = (name: string): boolean => {
        let known = assigned.get(name)
        if (known === undefined) assigned.set(name, (known = assignsGlobal(sf, (n) => n === name)))
        return known
    }
    const allowedOutside = (decl: ts.Declaration): boolean => {
        const imported = valueImportOf(decl)
        if (imported !== undefined) {
            if (imported.kind !== 'named') return false
            // A page's static asset (a stylesheet's class names, an image's URL): the bundler's output, no data.
            if (page && ts.isImportClause(decl) && pageResolution.asset(imported.module)) return true
            if (!ts.isImportSpecifier(decl) || decl.name.text !== imported.name) return false
            return (
                (INERT_IMPORTS[imported.module] ?? []).includes(imported.name) ||
                (page && (PAGE_IMPORTS[imported.module] ?? []).includes(imported.name))
            )
        }
        return (
            ts.isVariableDeclaration(decl) &&
            isConst(decl) &&
            decl.initializer !== undefined &&
            isPrimitiveLiteral(src, decl.initializer)
        )
    }
    const names = new Set<string>()
    /** The module specifiers each listed name is imported from, as the file writes them. */
    const sources = new Map<string, Set<string>>()
    const source = (name: string, specifier: string) =>
        sources.set(name, (sources.get(name) ?? new Set()).add(specifier))
    let refusal: string | null = null
    const refuse = (why: string): false => {
        refusal ??= why
        return false
    }
    /**
     * Counts a non-inert declaration from outside the handler under its name, or refuses it. Only an IMPORT counts: under
     * its exported name (never a default import, which has no exported name). Nothing of the route's own file does (but the primitive
     * consts reading nothing allows): an object, a function or any other value there can be filled or changed by code
     * of the file the scan does not walk, the handler's own callers included, as four rounds of review showed. A shared
     * value goes in a module, and the gate lists its import.
     */
    const count = (decl: ts.Declaration, id: ts.Identifier): boolean => {
        const imported = valueImportOf(decl)
        if (imported !== undefined) {
            if (imported.kind === 'namespace') return refuse(`\`${id.text}\` is a namespace import, the whole module`)
            // A default import has no exported name to hold it to, only the local one the author chose.
            if (ts.isImportClause(decl)) return refuse(`\`${id.text}\` is a default import, which has no exported name`)
            if (ts.isImportSpecifier(decl) && decl.name.text === imported.name) {
                names.add(imported.name)
                source(imported.name, imported.module)
                return true
            }
            return refuse(`\`${id.text}\` is an import under another name than its exported \`${imported.name}\``)
        }
        if (ts.isImportSpecifier(decl) || ts.isImportClause(decl) || ts.isNamespaceImport(decl)) {
            return refuse(`\`${id.text}\` is a type-only import`)
        }
        if (ts.isImportEqualsDeclaration(decl)) {
            return refuse(`\`${id.text}\` is an \`import … = require(…)\`, a whole module`)
        }
        if (isAmbient(decl)) return refuse(`\`${id.text}\` is declared with \`declare\`, so its value is out of sight`)
        if (page) {
            return refuse(
                `\`${id.text}\` is a declaration of the page's own file, which code of the file can change: write the ` +
                    'value inline where the page uses it (a literal), render it as a component of this file (a JSX ' +
                    "tag), or move it into a module and list the import in the page's reads-only entry (a const bound " +
                    'to a primitive literal is already inert)',
            )
        }
        return refuse(
            `\`${id.text}\` is a declaration of the route's own file, which code of the file can change; put it in a ` +
                'module and list the import',
        )
    }
    /** The symbol an identifier refers to, through a shorthand property and an export specifier. */
    const symbolAt = (id: ts.Identifier): ts.Symbol | undefined => {
        const parent = id.parent
        if (ts.isShorthandPropertyAssignment(parent) && parent.name === id) {
            return checker.getShorthandAssignmentValueSymbol(parent)
        }
        if (ts.isExportSpecifier(parent)) return checker.getExportSpecifierLocalTargetSymbol(parent)
        return checker.getSymbolAtLocation(id)
    }
    /**
     * A page's use of an import PAGE_MEMBERS allows only through some members: true for a listed member used as listed,
     * a refusal (no name can excuse it) for anything else.
     */
    const memberUse = (id: ts.Identifier, name: string, members: Readonly<Record<string, MemberUse>>): boolean => {
        const allowed = Object.entries(members)
            .map(([member, use]) => `\`${name}.${member}${use === 'call' ? '()' : ''}\``)
            .join(', ')
        const parent = id.parent
        if (!ts.isPropertyAccessExpression(parent) || parent.expression !== id) {
            return refuse(
                `\`${name}\` is used itself (passed along, aliased, spread or read whole), and a page may use it only as ` +
                    `${allowed}, since what else it reaches may be org-scoped`,
            )
        }
        const member = parent.name.text
        const use = Object.hasOwn(members, member) ? members[member] : undefined
        if (use === 'read') return true
        if (use === 'call' && ts.isCallExpression(parent.parent) && parent.parent.expression === parent) return true
        return refuse(
            `\`${name}.${member}\` is used${use === 'call' ? ' without being called' : ''}, and a page may use ` +
                `\`${name}\` only as ${allowed}, since what else it reaches may be org-scoped`,
        )
    }
    /** The same-file components read as part of the page so far: each is read once, and a cycle ends. */
    const followed = new Set<ts.Node>([fn])
    /** Reads `current` (the handler, or a same-file component it renders), counting what it names. */
    const analyse = (current: ts.FunctionLikeDeclaration): void => {
        // The handler itself is not inside it: a property hung on it (`GET.load = load`) would be out of sight.
        const inside = (decl: ts.Declaration) => decl !== current && within(decl, current)
        const dynamic = page ? renderedImports(src, current) : { calls: new Set<ts.Node>(), bindings: new Map() }
        /** Records what `id` refers to; false when no name can excuse it. */
        const reference = (id: ts.Identifier): boolean => {
            const symbol = symbolAt(id)
            const decl = symbol?.declarations?.[0]
            if (decl === undefined) {
                if ((INERT_GLOBALS.has(id.text) || GLOBAL_ERROR.test(id.text)) && !assignedGlobal(id.text)) return true
                return refuse(`\`${id.text}\` is a global off the inert list`)
            }
            // The handler naming itself: what is hung on it (`GET.load = load`) is out of sight, whatever it is called.
            const bound = variableOf(decl)?.initializer
            if (decl === fn || (bound !== undefined && unwrap(bound) === fn)) {
                return refuse('it refers to itself, and what is hung on a handler is out of sight')
            }
            const loaded = dynamic.bindings.get(decl)
            if (loaded !== undefined) {
                if (MEMBER_NAMES.has(id.text)) return refuse(memberSource(id.text, `import('${loaded}')`))
                if (!isJsxTagName(id)) {
                    return refuse(
                        `\`${id.text}\` is loaded with \`import('${loaded}')\`, and a page may use what it loads ` +
                            'with import() only to render it as a component (a JSX tag)',
                    )
                }
                // Rendered out of sight only from a client module or a package; a server module of the app is counted.
                if (pageResolution?.renderable(loaded, id.text) !== true) {
                    names.add(id.text)
                    source(id.text, loaded)
                }
                return true
            }
            if (inside(decl) || allowedOutside(decl)) return true
            if (page) {
                const imported = valueImportOf(decl)
                // A name PAGE_MEMBERS allows only through members comes first, whatever else it is used as (a JSX tag
                // included), and is never countable: no reads-only entry can list it, from SSSB's module or any other.
                if (imported?.kind === 'named' && MEMBER_NAMES.has(imported.name)) {
                    if (!ts.isImportSpecifier(decl) || decl.name.text !== imported.name) return count(decl, id)
                    const members = PAGE_MEMBERS[imported.module]?.[imported.name]
                    if (members === undefined) return refuse(memberSource(imported.name, `'${imported.module}'`))
                    return memberUse(id, imported.name, members)
                }
                // An imported Server Action handed on by reference, a JSX attribute's whole value (`<form
                // action={saveItem}>`, `<Form action={saveItem} />`). The page does not call it, though a component it
                // hands it to may, even during the render; either way the scan judges it on its own as the POST it is,
                // so it must reach authorize itself (any reachable authorize: ADR-0012's may-reach limit). Called by
                // the page, or used any other way, it counts.
                if (
                    imported?.kind === 'named' &&
                    isJsxAttributeValue(id) &&
                    pageResolution?.serverAction(imported.module, imported.name) === true
                ) {
                    return true
                }
                if (isJsxTagName(id)) {
                    if (imported !== undefined) {
                        // A namespace's member that PAGE_MEMBERS names (`<kit.auth.listMembers />`) is not a component.
                        const member = ts.isPropertyAccessExpression(id.parent) ? id.parent.name.text : undefined
                        if (imported.kind === 'namespace' && member !== undefined && MEMBER_NAMES.has(member)) {
                            return refuse(memberSource(member, `the namespace import \`${id.text}\``))
                        }
                        // An imported component the page renders, from a client module or a package: out of sight. A
                        // server component of the app's own may load its own data, so it is counted below.
                        const exported = imported.kind === 'namespace' ? member : imported.name
                        if (pageResolution?.renderable(imported.module, exported) === true) return true
                    } else {
                        // A component of the page's own file: in sight, so read as part of the page.
                        const component = isDirectJsxTag(id) ? sameFileComponent(src, decl) : undefined
                        if (component !== undefined) {
                            if (!followed.has(component)) {
                                followed.add(component)
                                analyse(component)
                            }
                            return refusal === null
                        }
                    }
                }
            }
            return count(decl, id)
        }
        const visit = (node: ts.Node): void => {
            if (refusal !== null) return
            // A type runs nothing, and names nothing the handler reads.
            // An instantiation expression (`load<T>`) is an ExpressionWithTypeArguments, which is a type node holding a value.
            if (ts.isExpressionWithTypeArguments(node)) return visit(node.expression)
            if (ts.isTypeNode(node) || ts.isTypeAliasDeclaration(node) || ts.isInterfaceDeclaration(node)) return
            if (ts.isClassLike(node)) return void refuse('it declares a class, whose members run code out of sight')
            if (ts.isMetaProperty(node)) return void refuse('it reads `import.meta` or `new.target`')
            if (
                ts.isCallExpression(node) &&
                node.expression.kind === ts.SyntaxKind.ImportKeyword &&
                !dynamic.calls.has(node)
            ) {
                return void refuse(
                    page
                        ? 'it loads a module with `import()` other than to render what it takes from it ' +
                              "(`const { Form } = await import('…')`, Form only a JSX tag)"
                        : 'it loads a module with `import()`',
                )
            }
            if (ts.isVariableDeclarationList(node) && (node.flags & ts.NodeFlags.Using) !== 0) {
                return void refuse('it has a `using` declaration, whose disposer runs')
            }
            if (
                (ts.isPropertyAccessExpression(node) && ESCAPE_MEMBERS.has(node.name.text)) ||
                (ts.isBindingElement(node) && ESCAPE_MEMBERS.has(bindingKey(node, sf))) ||
                (ts.isElementAccessExpression(node) &&
                    ts.isStringLiteralLike(node.argumentExpression) &&
                    ESCAPE_MEMBERS.has(node.argumentExpression.text))
            ) {
                return void refuse('it reads a `constructor` or `__proto__` member')
            }
            if (ts.isIdentifier(node) && isReference(node) && !reference(node)) return
            ts.forEachChild(node, visit)
        }
        visit(current)
    }
    analyse(fn)
    return refusal === null ? { names, sources, refusal: null } : { names: null, sources: null, refusal }
}

/** Whether `id` is a JSX tag's name, or the head of one (`<UI.Card>`): a component rendered, not a value read. */
function isJsxTagName(id: ts.Identifier): boolean {
    let node: ts.Node = id
    while (ts.isPropertyAccessExpression(node.parent) && node.parent.expression === node) node = node.parent
    return isDirectJsxTag(node)
}

/** Whether `id` is the whole value of a JSX attribute (`action={saveItem}`): handed on, not called or read. */
function isJsxAttributeValue(id: ts.Identifier): boolean {
    const parent = id.parent
    return ts.isJsxExpression(parent) && parent.expression === id && ts.isJsxAttribute(parent.parent)
}

/** Whether `node` is itself a JSX opening, closing or self-closing tag's name. */
function isDirectJsxTag(node: ts.Node): boolean {
    const parent = node.parent
    return (
        (ts.isJsxOpeningElement(parent) || ts.isJsxSelfClosingElement(parent) || ts.isJsxClosingElement(parent)) &&
        parent.tagName === node
    )
}

/**
 * The function a same-file component's declaration binds, when a page may read it as part of itself: a function
 * declared once with a body and never reassigned, or a `const` bound to a function literal; never a generator, an
 * ambient declaration or a class.
 */
function sameFileComponent(src: Source, decl: ts.Declaration): ts.FunctionLikeDeclaration | undefined {
    if (isAmbient(decl)) return undefined
    if (ts.isFunctionDeclaration(decl)) {
        return decl.body && !decl.asteriskToken && !isReassigned(src, decl) && !isRedeclared(decl) ? decl : undefined
    }
    if (ts.isVariableDeclaration(decl) && ts.isIdentifier(decl.name) && isConst(decl) && decl.initializer) {
        const init = unwrap(decl.initializer)
        if (isFunctionLiteral(init) && !init.asteriskToken) return init
    }
    return undefined
}

/**
 * The `import()` calls in `fn` (lexically) that a page may make, and the names each binds: a literal specifier, the
 * call awaited as a `const`'s initializer (`const { A } = await import('m')`), or one element of an array that is the
 * only argument of the global `Promise.all`, awaited as a `const`'s initializer and array-destructured
 * (`const [{ A }, t] = await Promise.all([import('m'), …])`); the object pattern's every element a plain name kept
 * under its exported name (no rename, default, rest or nesting). A page may then use each name only as a JSX tag.
 */
function renderedImports(
    src: Source,
    fn: ts.FunctionLikeDeclaration,
): { calls: Set<ts.Node>; bindings: Map<ts.Declaration, string> } {
    const calls = new Set<ts.Node>()
    const bindings = new Map<ts.Declaration, string>()
    const constName = (initializer: ts.Node): ts.BindingName | undefined => {
        const parent = initializer.parent
        return ts.isVariableDeclaration(parent) && parent.initializer === initializer && isConst(parent)
            ? parent.name
            : undefined
    }
    const patternOf = (call: ts.CallExpression): ts.BindingName | undefined => {
        const parent = call.parent
        if (ts.isAwaitExpression(parent)) return constName(parent)
        if (!ts.isArrayLiteralExpression(parent) || parent.elements.some(ts.isSpreadElement)) return undefined
        const all = parent.parent
        if (
            !ts.isCallExpression(all) ||
            all.arguments.length !== 1 ||
            all.arguments[0] !== parent ||
            !isGlobalMember(src, all.expression, 'Promise', 'all') ||
            !ts.isAwaitExpression(all.parent)
        ) {
            return undefined
        }
        const whole = constName(all.parent)
        if (whole === undefined || !ts.isArrayBindingPattern(whole)) return undefined
        const element = whole.elements[parent.elements.indexOf(call)]
        return element && ts.isBindingElement(element) && !element.dotDotDotToken && !element.initializer
            ? element.name
            : undefined
    }
    const visit = (node: ts.Node): void => {
        if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
            const [specifier] = node.arguments
            const pattern = node.arguments.length === 1 ? patternOf(node) : undefined
            const plain =
                pattern !== undefined &&
                ts.isObjectBindingPattern(pattern) &&
                pattern.elements.every(
                    (element) =>
                        !element.dotDotDotToken &&
                        !element.initializer &&
                        ts.isIdentifier(element.name) &&
                        (element.propertyName === undefined ||
                            (ts.isIdentifier(element.propertyName) && element.propertyName.text === element.name.text)),
                )
            if (plain && specifier !== undefined && ts.isStringLiteralLike(specifier)) {
                calls.add(node)
                for (const element of pattern.elements) bindings.set(element, specifier.text)
            }
        }
        ts.forEachChild(node, visit)
    }
    visit(fn)
    return { calls, bindings }
}

/** A binding element's key as written: its property name (a string or computed string literal key unquoted) or name. */
function bindingKey(node: ts.BindingElement, sf: ts.SourceFile): string {
    const key = node.propertyName ?? node.name
    if (ts.isComputedPropertyName(key) && ts.isStringLiteralLike(key.expression)) return key.expression.text
    return key.getText(sf).replace(/^['"]|['"]$/g, '')
}

/** Whether a declaration is ambient: `declare`d itself, or inside a `declare global` or `declare module` block. */
function isAmbient(decl: ts.Node): boolean {
    for (let node: ts.Node | undefined = decl; node !== undefined && !ts.isSourceFile(node); node = node.parent) {
        if (
            ts.canHaveModifiers(node) &&
            (ts.getCombinedModifierFlags(node as ts.Declaration) & ts.ModifierFlags.Ambient) !== 0
        ) {
            return true
        }
        if (ts.isModuleDeclaration(node)) return true
    }
    return false
}

/**
 * A primitive literal: a string, a number (signed), a bigint, a boolean, `null`, `undefined` or a template with no
 * substitutions. An object or array literal is not one: `const` fixes the binding, not the contents, which any code in
 * the file (`cache[org] = await load(org)`) can fill.
 */
function isPrimitiveLiteral(src: Source, expression: ts.Expression): boolean {
    const e = unwrap(expression)
    switch (e.kind) {
        case ts.SyntaxKind.StringLiteral:
        case ts.SyntaxKind.NumericLiteral:
        case ts.SyntaxKind.BigIntLiteral:
        case ts.SyntaxKind.NoSubstitutionTemplateLiteral:
        case ts.SyntaxKind.TrueKeyword:
        case ts.SyntaxKind.FalseKeyword:
        case ts.SyntaxKind.NullKeyword:
            return true
    }
    if (ts.isPrefixUnaryExpression(e)) {
        return (
            (e.operator === ts.SyntaxKind.MinusToken || e.operator === ts.SyntaxKind.PlusToken) &&
            ts.isNumericLiteral(unwrap(e.operand))
        )
    }
    return ts.isIdentifier(e) && e.text === 'undefined' && declarationOf(src, e) === undefined
}

/**
 * Whether an identifier names a value at this point, rather than being a property's or a declaration's own name, a
 * label, a JSX attribute or an intrinsic JSX tag (`<div>`). A shorthand property (`{ store }`) is a reference.
 */
function isReference(id: ts.Identifier): boolean {
    const parent = id.parent
    if (ts.isPropertyAccessExpression(parent)) return parent.expression === id
    if (ts.isQualifiedName(parent)) return false
    if (
        (ts.isPropertyAssignment(parent) ||
            ts.isMethodDeclaration(parent) ||
            ts.isPropertyDeclaration(parent) ||
            ts.isGetAccessorDeclaration(parent) ||
            ts.isSetAccessorDeclaration(parent) ||
            ts.isEnumMember(parent) ||
            ts.isJsxAttribute(parent)) &&
        parent.name === id
    ) {
        return false
    }
    if (ts.isBindingElement(parent) && (parent.propertyName === id || parent.name === id)) return false
    if (
        (ts.isVariableDeclaration(parent) ||
            ts.isParameter(parent) ||
            ts.isFunctionDeclaration(parent) ||
            ts.isFunctionExpression(parent) ||
            ts.isEnumDeclaration(parent)) &&
        parent.name === id
    ) {
        return false
    }
    if ((ts.isLabeledStatement(parent) || ts.isBreakOrContinueStatement(parent)) && parent.label === id) return false
    if (
        (ts.isJsxOpeningElement(parent) || ts.isJsxSelfClosingElement(parent) || ts.isJsxClosingElement(parent)) &&
        parent.tagName === id &&
        /^[a-z]/.test(id.text)
    ) {
        return false
    }
    return true
}

/**
 * A parameter that runs no code when the handler is called: no default anywhere in it, and no computed key in a
 * destructuring pattern. Next's own `(request, { params })` is fine; `{ params = wipe() }` is not.
 */
function runsNothing(p: ts.ParameterDeclaration | ts.BindingElement): boolean {
    if (p.initializer !== undefined) return false
    if (ts.isBindingElement(p) && p.propertyName !== undefined && ts.isComputedPropertyName(p.propertyName))
        return false
    if (ts.isIdentifier(p.name)) return true
    return p.name.elements.every((element) => ts.isOmittedExpression(element) || runsNothing(element))
}

const RESPONSE_CONSTRUCTORS = ['Response', 'NextResponse']
/** A global constructor that may be thrown from the gate: an `Error`, which does nothing when built. */
const GLOBAL_ERROR = /^(?:[A-Z][A-Za-z]*)?Error$/
const RESPONSE_FACTORIES = ['Response.json', 'Response.redirect', 'NextResponse.json', 'NextResponse.redirect']

/** `return <response>` or `throw new X(…)`, alone or alone in a block, built from literals only. */
function isInertExit(src: Source, s: ts.Statement): boolean {
    if (ts.isBlock(s)) return s.statements.length === 1 && isInertExit(src, s.statements[0]!)
    if (ts.isReturnStatement(s)) {
        const e = s.expression && unwrap(s.expression)
        if (!e || !(ts.isNewExpression(e) || ts.isCallExpression(e))) return false
        const name = globalOrGateName(src, e.expression)
        const allowed = ts.isNewExpression(e) ? RESPONSE_CONSTRUCTORS : RESPONSE_FACTORIES
        return name !== undefined && allowed.includes(name) && (e.arguments ?? []).every((a) => isLiteralValue(src, a))
    }
    if (ts.isThrowStatement(s)) {
        // A constructor runs code when built, so only one known to do nothing may be thrown: a global Error, or one
        // of SSSB's port errors imported from ERRORS_MODULE. Any other import (`throw new PurgeTenant('all')`) may
        // do anything, and other globals (a WebSocket) do I/O.
        const e = unwrap(s.expression)
        if (!ts.isNewExpression(e)) return false
        const name = globalOrGateName(src, e.expression)
        const global = isGlobal(src, e.expression)
        return (
            name !== undefined &&
            (global ? GLOBAL_ERROR.test(name) : importedFrom(src, e.expression) === ERRORS_MODULE) &&
            (e.arguments ?? []).every((a) => isLiteralValue(src, a))
        )
    }
    return false
}

/** The module whose errors (`NotFoundError` and the rest) the simulated-mode gate may throw. */
const ERRORS_MODULE = '@sssb/kit/ports/errors'

/** The module a callee's head is a value import from, or undefined. */
function importedFrom(src: Source, callee: ts.Expression): string | undefined {
    let head = unwrap(callee)
    while (ts.isPropertyAccessExpression(head)) head = unwrap(head.expression)
    return ts.isIdentifier(head) ? valueImportOf(declarationOf(src, head))?.module : undefined
}

/**
 * Whether the file assigns to a global the gate's inert exit relies on (`Response`, `NextResponse`, `JSON`, an
 * `…Error`, or `globalThis`), or to a property of one (`Response.json = …`): an assignment replaces what the exit
 * builds with code of the file's own. Undeclared names only; a declared one is not the global anyway.
 */
function assignsGateGlobal(sf: ts.SourceFile): boolean {
    return assignsGlobal(
        sf,
        (name) =>
            name === 'Response' ||
            name === 'NextResponse' ||
            name === 'JSON' ||
            name === 'globalThis' ||
            GLOBAL_ERROR.test(name),
    )
}

/** Whether the file assigns to an undeclared name `relied` accepts, or to a property of one (`fetch.x = …`). */
function assignsGlobal(sf: ts.SourceFile, relied: (name: string) => boolean): boolean {
    let found = false
    const visit = (node: ts.Node): void => {
        if (found) return
        if (
            ts.isBinaryExpression(node) &&
            node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
            node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
        ) {
            let head = unwrap(node.left)
            while (ts.isPropertyAccessExpression(head) || ts.isElementAccessExpression(head))
                head = unwrap(head.expression)
            if (ts.isIdentifier(head) && relied(head.text) && !hasLocalDeclaration(sf, head.text)) found = true
        }
        ts.forEachChild(node, visit)
    }
    visit(sf)
    return found
}

/** Whether `name` is declared anywhere in the file (a variable, function, class, parameter or import). */
function hasLocalDeclaration(sf: ts.SourceFile, name: string): boolean {
    let found = false
    const visit = (node: ts.Node): void => {
        if (found) return
        const declared =
            (ts.isVariableDeclaration(node) ||
                ts.isFunctionDeclaration(node) ||
                ts.isClassDeclaration(node) ||
                ts.isParameter(node) ||
                ts.isImportSpecifier(node) ||
                ts.isImportClause(node) ||
                ts.isNamespaceImport(node) ||
                ts.isBindingElement(node)) &&
            node.name !== undefined &&
            ts.isIdentifier(node.name) &&
            node.name.text === name
        if (declared) found = true
        else ts.forEachChild(node, visit)
    }
    visit(sf)
    return found
}

/** The callee's head is declared nowhere in the file. */
function isGlobal(src: Source, callee: ts.Expression): boolean {
    let head = unwrap(callee)
    while (ts.isPropertyAccessExpression(head)) head = unwrap(head.expression)
    return ts.isIdentifier(head) && declarationOf(src, head) === undefined
}

/** A callee's dotted name when its head is a global (declared nowhere in the file), or its gate name if imported. */
function globalOrGateName(src: Source, callee: ts.Expression): string | undefined {
    let head = unwrap(callee)
    while (ts.isPropertyAccessExpression(head)) head = unwrap(head.expression)
    if (!ts.isIdentifier(head)) return undefined
    return declarationOf(src, head) === undefined ? dottedName(callee) : gateName(src, callee)
}

/**
 * A value whose construction runs no code: a literal, `undefined`, a signed number, an array or object literal
 * of those (plain properties only, no spread, computed key, method or accessor), or `JSON.stringify` of one. An
 * identifier or a property read is not one: it can be an object whose `toJSON` or getter runs on use.
 */
function isLiteralValue(src: Source, expression: ts.Expression): boolean {
    const e = unwrap(expression)
    switch (e.kind) {
        case ts.SyntaxKind.StringLiteral:
        case ts.SyntaxKind.NumericLiteral:
        case ts.SyntaxKind.BigIntLiteral:
        case ts.SyntaxKind.NoSubstitutionTemplateLiteral:
        case ts.SyntaxKind.TrueKeyword:
        case ts.SyntaxKind.FalseKeyword:
        case ts.SyntaxKind.NullKeyword:
            return true
    }
    if (ts.isIdentifier(e)) return e.text === 'undefined' && declarationOf(src, e) === undefined
    if (ts.isPrefixUnaryExpression(e)) {
        return (
            (e.operator === ts.SyntaxKind.MinusToken || e.operator === ts.SyntaxKind.PlusToken) &&
            ts.isNumericLiteral(unwrap(e.operand))
        )
    }
    if (ts.isArrayLiteralExpression(e)) {
        return e.elements.every((element) => ts.isOmittedExpression(element) || isLiteralValue(src, element))
    }
    if (ts.isObjectLiteralExpression(e)) {
        return e.properties.every(
            (p) =>
                ts.isPropertyAssignment(p) && !ts.isComputedPropertyName(p.name) && isLiteralValue(src, p.initializer),
        )
    }
    if (ts.isCallExpression(e)) {
        return (
            globalOrGateName(src, e.expression) === 'JSON.stringify' &&
            e.arguments.every((argument) => isLiteralValue(src, argument))
        )
    }
    return false
}

/** The file reads `module.exports`, `module['exports']` or a free `exports`: CommonJS, whatever else it has. */
function usesCommonJsExports(sf: ts.SourceFile, checker: ts.TypeChecker): boolean {
    let found = false
    const free = (node: ts.Node, name: string) =>
        ts.isIdentifier(node) && node.text === name && !checker.getSymbolAtLocation(node)?.declarations?.length
    const walk = (node: ts.Node): void => {
        if (found) return
        if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
            const member = ts.isPropertyAccessExpression(node)
                ? node.name.text
                : ts.isStringLiteralLike(node.argumentExpression)
                  ? node.argumentExpression.text
                  : undefined
            if ((free(node.expression, 'module') && member === 'exports') || free(node.expression, 'exports')) {
                found = true
                return
            }
        }
        if (ts.isCallExpression(node) && node.arguments.some((a) => free(a, 'exports'))) {
            found = true
            return
        }
        ts.forEachChild(node, walk)
    }
    walk(sf)
    return found
}

function readCompilerOptions(tsconfig: string): ts.CompilerOptions {
    const parsed = ts.getParsedCommandLineOfConfigFile(
        tsconfig,
        {},
        {
            ...ts.sys,
            // Only the options are wanted; listing the project's files would walk the whole app for nothing.
            readDirectory: () => [],
            onUnRecoverableConfigFileDiagnostic: (diagnostic) => {
                throw new Error(`${tsconfig}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ')}`)
            },
        },
    )
    if (!parsed) throw new Error(`${tsconfig}: could not be read`)
    return parsed.options
}
