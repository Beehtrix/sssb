// THE REQUEST'S OWN URL, followed from where it is made to where it is sent on: the URL half of
// sssb/no-raw-request-origin (./rules.js; the header half is ./patterns.js's visitorHeaderSelector). Behind SssbApp,
// `request.url` and `nextUrl` name the server's own bind address and port, never the visitor's host, so an absolute
// URL built on them is wrong wherever a visitor or a third party sees it. Its path and search parameters are right.
//
// A selector cannot follow a variable or a TypeScript wrapper, so this is a visitor over the scope manager's references
// (safeinsights/sssb#242). It reports only where the URL reaches a visitor or a third party, never the URL's mere
// existence as a string: a cache key, a rebuilt request, a log line or a check on it is the server's own business.
// It starts from a SOURCE on the REQUEST: a parameter or a free name named like one (`req`, `request`, `nextRequest`,
// `_req`), a `.req`/`.request` member (`ctx.request`), a local taken from one (`const req = ctx.req`,
// `const { request } = ctx`), or, in a route handler's file, the first parameter of a function it exports under a
// verb's name (`export function POST(r)`, `export { handler as GET }`; not a wrapper's function, whose parameters are
// the wrapper's to say). Any other local named like the request (`const request = await getRequest(id)`) and another
// object's `.url` or `.nextUrl` are someone else's URL.
// - the request's whole URL: a one-argument `new URL(<req>.url)` or `new URL(<req>.nextUrl)`, `<req>.nextUrl` (or a
//   `nextUrl` destructured from it), and a `clone()` of any of these, Next's idiom for a redirect with a new path;
// - `<req>.url`, the same URL as a string (or a `url` destructured from it);
// - a `url` or `nextUrl` destructured from the request, under its own name or another, with a default or without
//   (`const { url } = request`, `const { nextUrl: u = fallback } = req`), and a route handler's first parameter
//   destructured the same way (`export function GET({ nextUrl }: NextRequest)`), safeinsights/sssb#588; each is
//   followed to its references as an alias is, and the parts of a `nextUrl` destructured in place are read as its
//   origin (`const { nextUrl: { origin } } = request`);
// - `new URL(path, <the request's URL>)`, an absolute URL on the server's own host.
// It follows each through `!`, `as`, `satisfies`, `<T>`, `?.` and parentheses, a chain of `const` aliases (or a `let`/
// `var` never written again), a `clone()` or a copy (`new URL(u)`), and a string that starts with it (`String(u)`, `u.toString()`, `${u}/x`,
// `u + '/x'`, an alias's `u.href`; one that only carries it later, `'/sign-in?next=' + u`, is another link), and
// reports (a SINK):
// - a redirect, in a route handler's file (a `route.*` under `src/app`): a `redirect`, `rewrite` or
//   `permanentRedirect` handed it as its first argument, or a `Location` header (`headers: { Location: it }`,
//   `new Headers({ Location: it })`, `headers.set('Location', it)`). A route handler's sends the visitor to the
//   server's bind address. Not in the proxy, where Next relativizes a same-origin Location
//   (`next/dist/server/web/adapter.js`), nor in another module, which may be a proxy's helper the rule cannot tell
//   from a route's;
// - its `origin`, `host`, `hostname`, `protocol` or `port` read, by member or destructuring, anywhere, and its `href`
//   read off the source itself (`request.nextUrl.href`) for anything but a redirect in a route's file or the proxy;
// - `baseUrl: it`, the argument SSSB's `sendOrgInvite` and `applyDemoPreset` take, anywhere;
// - `new URL(path, it)`, reported where it is made, but in the proxy, where only its origin or a `baseUrl` of it is.
// Nothing at all once its host, hostname or `href` is written over (`u.host = publicHost`), on it or an alias of it; one
// written over on a clone or a copy clears only that object's sinks, never the source's. A protocol or a port written
// leaves the server's host in it. Not reported: a whole URL's path and search parameters, read or written; a string of
// it handed to `console.*` or anything but a sink above; the URL handed to a function of the app's own. Still uncaught,
// as any alias the rule cannot see: a URL returned, stored in an object, an array or a class field, a default
// parameter, a variable reassigned or first assigned outside its declaration (a destructuring assignment included), a
// computed member or key (`u['origin']`, `const { ['url']: u } = request`), the rest of a
// destructure (`const { ...rest } = request; rest.url`), a URL parsed by `URL.parse(request.url)` rather than built with
// `new URL(…)`, and a request under another name outside a route handler's parameters (a helper's
// `({ url }: Request) => …` included).
import { PROXY_FILE, visitorHeaderPattern } from './patterns.js'
import { isRouteFile } from './specifier-text.js'

const REQUEST_NAMED = /^_?(req|request|nextRequest)$/i
const REQUEST_MEMBER = /^(req|request)$/
const ROUTE_VERB = /^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)$/
const REDIRECT_NAME = /^(redirect|rewrite|permanentRedirect)$/
const ORIGIN_PART = /^(origin|host|hostname|protocol|port)$/
const PATH_PART = /^(pathname|search|searchParams|hash)$/
const WRAPPERS = new Set([
    'TSNonNullExpression',
    'TSAsExpression',
    'TSSatisfiesExpression',
    'TSTypeAssertion',
    'ChainExpression',
    'ParenthesizedExpression',
])

const unwrap = (node) => {
    while (node && WRAPPERS.has(node.type)) node = node.expression
    return node
}
/** The outermost wrapper around `node`, the node its real parent holds. */
const outermost = (node) => {
    while (node.parent && WRAPPERS.has(node.parent.type) && node.parent.expression === node) node = node.parent
    return node
}
const keyName = (node) =>
    node.computed ? undefined : node.key?.type === 'Identifier' ? node.key.name : node.key?.value
const memberName = (node) =>
    node?.type === 'MemberExpression' && !node.computed && node.property.type !== 'PrivateIdentifier'
        ? node.property.name
        : undefined
/** `new URL(…)`, `new globalThis.URL(…)`, `new window.URL(…)` or `new self.URL(…)`. */
const isUrlConstructor = (node) => {
    if (node?.type !== 'NewExpression') return false
    const callee = unwrap(node.callee)
    if (callee?.type === 'Identifier') return callee.name === 'URL'
    const of = unwrap(callee?.object)
    return memberName(callee) === 'URL' && of?.type === 'Identifier' && /^(globalThis|window|self)$/.test(of.name)
}
const isRedirectCallee = (callee) => {
    const target = unwrap(callee)
    return REDIRECT_NAME.test(target?.type === 'Identifier' ? target.name : (memberName(target) ?? ''))
}
const isConsoleCall = (call) => {
    const of = unwrap(unwrap(call.callee)?.object)
    return of?.type === 'Identifier' && of.name === 'console'
}
const isStringLiteral = (node) =>
    (node?.type === 'Literal' && typeof node.value === 'string') || node?.type === 'TemplateLiteral'

/** Whether `fn` is a function the file exports under an HTTP verb's name: a route handler Next hands the request. */
const isExportedRouteHandler = (fn) => {
    const program = (() => {
        let at = fn
        while (at.parent) at = at.parent
        return at
    })()
    /** Whether the module-level name `name` is exported under a verb's name (`export { handler as GET }`). */
    const exportedAsVerb = (name) =>
        program.body.some(
            (statement) =>
                statement.type === 'ExportNamedDeclaration' &&
                !statement.source &&
                statement.specifiers.some(
                    (specifier) =>
                        specifier.local.name === name &&
                        ROUTE_VERB.test(specifier.exported.name ?? specifier.exported.value ?? ''),
                ),
        )
    if (fn.type === 'FunctionDeclaration') {
        if (fn.parent?.type === 'ExportNamedDeclaration') return ROUTE_VERB.test(fn.id?.name ?? '')
        return fn.parent === program && fn.id !== null && exportedAsVerb(fn.id.name)
    }
    // A wrapper's function is not counted: what the wrapper hands it (a parsed body, a context) is the wrapper's to say.
    const at = outermost(fn)
    const declarator = at.parent
    if (declarator?.type !== 'VariableDeclarator' || declarator.init !== at || declarator.id.type !== 'Identifier') {
        return false
    }
    if (declarator.parent?.parent?.type === 'ExportNamedDeclaration') return ROUTE_VERB.test(declarator.id.name)
    return declarator.parent?.parent === program && exportedAsVerb(declarator.id.name)
}

/**
 * The URL half of sssb/no-raw-request-origin: visitors that report with messageId `origin`.
 * @param {import('eslint').Rule.RuleContext} context
 */
export function requestUrlVisitors(context) {
    const inProxy = PROXY_FILE.test(context.filename)
    // A route handler's file, where a redirect goes to the visitor as it is written (a `route.*` under `src/app`).
    const inRoute = isRouteFile(context.filename)
    const { sourceCode } = context

    /** Whether `node` is the request: named like it, or by any name a route handler's one parameter it was handed. */
    const isRequest = (node) => {
        const target = unwrap(node)
        if (target?.type === 'MemberExpression') return REQUEST_MEMBER.test(memberName(target) ?? '')
        if (target?.type !== 'Identifier') return false
        for (let scope = sourceCode.getScope(target); scope; scope = scope.upper) {
            const variable = scope.set.get(target.name)
            if (!variable) continue
            const [def] = variable.defs
            // A local named like the request is the request only when it is taken from one (`const req = ctx.req`,
            // `const { request } = ctx`); anything else (`const request = await getPersonalDataRequest(id)`) is not.
            if (variable.defs.some((d) => d.type === 'Variable')) {
                return variable.defs.length === 1 && REQUEST_NAMED.test(target.name) && takenFromRequest(def)
            }
            if (REQUEST_NAMED.test(target.name)) return true
            return (
                inRoute &&
                variable.defs.length === 1 &&
                def.type === 'Parameter' &&
                def.node.params[0] === def.name &&
                isExportedRouteHandler(def.node)
            )
        }
        return REQUEST_NAMED.test(target.name)
    }
    /** Whether a variable definition takes the request from where it is held: a `.req`/`.request` member, or a key. */
    const takenFromRequest = (def) => {
        if (def.node.id.type === 'ObjectPattern') {
            return def.node.id.properties.some(
                (p) => p.type === 'Property' && p.value === def.name && REQUEST_MEMBER.test(keyName(p) ?? ''),
            )
        }
        let init = unwrap(def.node.init)
        if (init?.type === 'AwaitExpression') init = unwrap(init.argument)
        return REQUEST_MEMBER.test(memberName(init) ?? '')
    }
    /** The variable `id` names, from the innermost scope out, or undefined. */
    const variableOf = (id) => {
        for (let scope = sourceCode.getScope(id); scope; scope = scope.upper) {
            const variable = scope.set.get(id.name)
            if (variable) return variable
        }
        return undefined
    }
    /** Whether something writes the variable again after its initial value (or binds it twice). */
    const rewritten = (variable) =>
        variable.defs.length !== 1 || variable.references.some((ref) => ref.isWrite() && !ref.init)
    /**
     * Whether an object pattern destructures the request itself: a declarator's whole pattern whose initial value is
     * the request (`const { url } = request`), or, in a route handler's file, the first parameter of a function it
     * exports under a verb's name (`export function GET({ nextUrl }: NextRequest)`, `({ url } = fallback)`).
     */
    const isRequestPattern = (pattern) => {
        if (pattern?.type !== 'ObjectPattern') return false
        const parent = pattern.parent
        if (parent?.type === 'VariableDeclarator') return parent.id === pattern && isRequest(parent.init)
        const param = parent?.type === 'AssignmentPattern' && parent.left === pattern ? parent : pattern
        const fn = param.parent
        return (
            inRoute &&
            /^(FunctionDeclaration|FunctionExpression|ArrowFunctionExpression)$/.test(fn?.type ?? '') &&
            fn.params[0] === param &&
            isExportedRouteHandler(fn)
        )
    }
    /** The pattern a property's value binds, past a default (`{ url = '' }`, `{ nextUrl: { origin } = {} }`). */
    const boundBy = (value) => (value?.type === 'AssignmentPattern' ? value.left : value)
    /** `<req>.url`, the request's URL as a string. (A `url` destructured from it is judgeRequestPattern's.) */
    const isRequestUrlString = (node) => {
        const target = unwrap(node)
        return memberName(target) === 'url' && isRequest(target.object)
    }
    /** The one declarator a `const`/`let` named by `id` is bound by, or undefined. */
    const declaratorOf = (id) => {
        for (let scope = sourceCode.getScope(id); scope; scope = scope.upper) {
            const variable = scope.set.get(id.name)
            if (!variable) continue
            const [def] = variable.defs
            return variable.defs.length === 1 && def.type === 'Variable' ? def.node : undefined
        }
        return undefined
    }
    /** `<req>.nextUrl`. (A `nextUrl` destructured from it is judgeRequestPattern's, as an alias.) */
    const isRequestNextUrl = (node) => {
        const target = unwrap(node)
        return memberName(target) === 'nextUrl' && isRequest(target.object)
    }
    /** Whether `node` is the request's whole URL, as a URL. */
    const isWholeUrl = (node) => {
        const target = unwrap(node)
        if (isRequestNextUrl(target)) return true
        if (isUrlConstructor(target) && target.arguments.length === 1) {
            return isRequestUrlString(target.arguments[0]) || isRequestNextUrl(target.arguments[0])
        }
        if (target?.type === 'CallExpression' && target.arguments.length === 0) {
            const callee = unwrap(target.callee)
            return memberName(callee) === 'clone' && isRequestNextUrl(callee.object)
        }
        return false
    }
    /** `new URL(path, <the request's URL>)`, on the URL or its string. */
    const isUrlOnRequest = (node) =>
        isUrlConstructor(node) &&
        node.arguments.length === 2 &&
        (isRequestUrlString(node.arguments[1]) || isWholeUrl(node.arguments[1]))

    /** The identifiers that read a declarator's variable; `[undefined]` when it is written again after its initial value. */
    const referencesOf = (declarator) => {
        const [variable] = sourceCode.getDeclaredVariables(declarator)
        if (!variable || variable.references.some((ref) => ref.isWrite() && !ref.init)) return [undefined]
        return variable.references.filter((ref) => !ref.init && ref.isRead()).map((ref) => ref.identifier)
    }

    /** `<x>.headers`, `headers()`, or a name that says headers. */
    const isHeadersLike = (node) =>
        memberName(node) === 'headers' ||
        (node?.type === 'Identifier' && /headers/i.test(node.name)) ||
        (node?.type === 'CallExpression' &&
            unwrap(node.callee)?.type === 'Identifier' &&
            node.callee.name === 'headers')
    /** An object literal that is a response's headers: a `headers:` property's value, or `new Headers({…})`'s. */
    const isHeadersObject = (object) => {
        const at = outermost(object)
        const parent = at.parent
        if (parent?.type === 'Property' && parent.value === at) return keyName(parent) === 'headers'
        return (
            parent?.type === 'NewExpression' &&
            unwrap(parent.callee)?.type === 'Identifier' &&
            parent.callee.name === 'Headers' &&
            parent.arguments[0] === at
        )
    }
    /**
     * The sinks of a clone or a copy of the URL at `node`: the same URL, but an object of its own, so a host written
     * over on it clears its own sinks (an inert `path`), never those of what it was made from.
     */
    const derivedSinks = (node, visited) => {
        const sinks = sinksOf(node, visited)
        return sinks.some(({ kind }) => kind === 'rebased') ? [{ kind: 'path', node }] : sinks
    }
    /** What a destructure of the URL reads: its origin parts and `href` as `origin`, its path as `path`. */
    const patternSinks = (pattern) =>
        pattern.properties.map((property) => {
            const key = property.type === 'Property' ? keyName(property) : undefined
            if (ORIGIN_PART.test(key ?? '') || key === 'href') return { kind: 'origin', node: property }
            if (PATH_PART.test(key ?? '')) return { kind: 'path', node: property }
            return { kind: 'unknown', node: property }
        })
    /**
     * Where the value at `node` goes, as a list of `{ kind, node }`: `redirect` (a redirect's first argument, or a
     * `Location` header, directly or as a string), `origin` (its origin, host, protocol, port or `href`, read),
     * `rebased` (its origin, host, protocol, port or `href` written: the URL no longer names the server), `base` (the
     * base of a `new URL(path, it)`), `baseUrl`, `path` (its path or search parameters, read or written), `log` or
     * `unknown`. A string of the URL is followed on to where the string goes, as the URL is. A variable's initial
     * value is followed to each of its references, each declarator once (`visited`), so no chain of aliases is walked
     * twice.
     */
    const sinksOf = (node, visited = new Set()) => {
        const top = outermost(node)
        const parent = top.parent
        const unknown = [{ kind: 'unknown', node: top }]
        const stringOf = (stringNode) => {
            const at = outermost(stringNode)
            const call = at.parent
            if (call?.type === 'CallExpression' && call.arguments.includes(at) && isConsoleCall(call)) {
                return [{ kind: 'log', node: stringNode }]
            }
            return sinksOf(stringNode, visited)
        }
        switch (parent?.type) {
            case 'CallExpression':
                // `headers.set('Location', it)`: a redirect written by hand.
                if (
                    parent.arguments[1] === top &&
                    /^(set|append)$/.test(memberName(unwrap(parent.callee)) ?? '') &&
                    isHeadersLike(unwrap(unwrap(parent.callee).object)) &&
                    /^location$/i.test(String(unwrap(parent.arguments[0])?.value ?? ''))
                ) {
                    return [{ kind: 'redirect', node: parent }]
                }
                if (parent.arguments[0] !== top) return unknown
                if (isRedirectCallee(parent.callee)) return [{ kind: 'redirect', node: parent }]
                if (
                    parent.callee.type === 'Identifier' &&
                    parent.callee.name === 'String' &&
                    parent.arguments.length === 1
                ) {
                    return stringOf(parent)
                }
                return unknown
            case 'MemberExpression': {
                if (parent.object !== top) return unknown
                const name = memberName(parent)
                const use = parent.parent
                const written =
                    (use.type === 'AssignmentExpression' && use.left === parent) ||
                    (use.type === 'UpdateExpression' && use.argument === parent) ||
                    (use.type === 'UnaryExpression' && use.operator === 'delete')
                if (name === 'toString' || name === 'toJSON') {
                    return use.type === 'CallExpression' && use.callee === parent ? stringOf(use) : unknown
                }
                // A clone of an alias is the same URL again, an object of its own.
                if (name === 'clone' && use.type === 'CallExpression' && use.callee === parent) {
                    return derivedSinks(use, visited)
                }
                const assigned = written && use.type === 'AssignmentExpression'
                if (assigned && /^(host|hostname|href)$/.test(name ?? '')) return [{ kind: 'rebased', node: parent }]
                if (written || PATH_PART.test(name ?? '')) return [{ kind: 'path', node: parent }]
                // Its `href` is the whole URL as a string. Read off the source itself it reads as the origin, as it always
                // has, but where it goes into a redirect the proxy may answer; read off an alias it is followed like
                // any string of the URL (a cache key, a rebuilt request).
                if (name === 'href') {
                    const direct = visited.size === 0
                    const onward = stringOf(parent)
                    const redirected = onward.some(({ kind }) => kind === 'redirect')
                    if (!direct) return onward
                    return redirected && (inRoute || inProxy) ? onward : [{ kind: 'origin', node: parent }]
                }
                if (ORIGIN_PART.test(name ?? '')) return [{ kind: 'origin', node: parent }]
                return unknown
            }
            // A string that starts with it is the URL again; one that carries it later (`'/sign-in?next=' + url`) is a
            // link of another origin that only names it.
            case 'TemplateLiteral':
                return parent.expressions[0] === top && parent.quasis[0].value.cooked === ''
                    ? stringOf(parent)
                    : unknown
            case 'BinaryExpression': {
                const other = parent.left === top ? parent.right : parent.left
                const startsIt = parent.left === top || unwrap(other)?.value === ''
                return parent.operator === '+' && startsIt && isStringLiteral(unwrap(other))
                    ? stringOf(parent)
                    : unknown
            }
            case 'NewExpression':
                if (!isUrlConstructor(parent)) return unknown
                // A copy (`new URL(it)`) is the same URL again, an object of its own.
                if (parent.arguments.length === 1 && parent.arguments[0] === top) return derivedSinks(parent, visited)
                return parent.arguments.length === 2 && parent.arguments[1] === top
                    ? [{ kind: 'base', node: parent }]
                    : unknown
            case 'Property':
                if (parent.value !== top || parent.parent.type !== 'ObjectExpression') return unknown
                if (keyName(parent) === 'baseUrl') return [{ kind: 'baseUrl', node: parent }]
                // `headers: { Location: it }`: a redirect written by hand.
                return /^location$/i.test(keyName(parent) ?? '') && isHeadersObject(parent.parent)
                    ? [{ kind: 'redirect', node: parent }]
                    : unknown
            case 'VariableDeclarator':
                if (parent.init !== top) return unknown
                if (parent.id.type === 'ObjectPattern') return patternSinks(parent.id)
                if (parent.id.type !== 'Identifier' || visited.has(parent)) return unknown
                visited.add(parent)
                return referencesOf(parent).flatMap((id) => (id ? sinksOf(id, visited) : unknown))
            default:
                return unknown
        }
    }

    const seen = new Set()
    const report = (node) => {
        if (seen.has(node)) return
        seen.add(node)
        context.report({ node, messageId: 'origin' })
    }
    /**
     * What the request's URL (or its string) at `node` is reported for: a redirect in a route handler's file (in the
     * proxy Next keeps a same-origin redirect on the visitor's host, and elsewhere the scan cannot tell a proxy's helper
     * from a route's), its origin read or a `baseUrl`, anywhere; and a `new URL(path, it)` made on an alias, as one made
     * directly. Nothing, once its origin is written over (`u.host = publicHost`).
     */
    const judgeSinks = (node) => judge(sinksOf(node), [outermost(node)])
    /** judgeSinks over sinks already found; `direct` holds the nodes a `new URL(path, it)` made on is its own source. */
    const judge = (sinks, direct) => {
        if (sinks.some(({ kind }) => kind === 'rebased')) return
        for (const sink of sinks) {
            if (sink.kind === 'redirect' ? inRoute : sink.kind === 'origin' || sink.kind === 'baseUrl') {
                report(sink.node)
            } else if (sink.kind === 'base' && !direct.includes(sink.node.arguments[1])) {
                // A `new URL(path, <the URL>)` made directly is its own source; one made on an alias is not.
                urlOnRequest(sink.node)
            }
        }
    }
    /**
     * A `url` or `nextUrl` destructured from the request (safeinsights/sssb#588), followed as an alias of `<req>.url`
     * or `<req>.nextUrl` is: every reference's sinks judged together, so a host written over on one clears them all,
     * and an `href` read off it followed as a string. A `nextUrl` destructured in place is read for its parts.
     */
    const judgeRequestPattern = (pattern) => {
        for (const property of pattern.properties) {
            const key = property.type === 'Property' ? keyName(property) : undefined
            if (key !== 'url' && key !== 'nextUrl') continue
            const bound = boundBy(property.value)
            if (bound?.type === 'ObjectPattern') {
                if (key !== 'nextUrl') continue
                for (const sink of patternSinks(bound)) if (sink.kind === 'origin') report(sink.node)
                continue
            }
            if (bound?.type !== 'Identifier') continue
            const variable = variableOf(bound)
            if (!variable || rewritten(variable)) continue
            const reads = variable.references.filter((ref) => !ref.init && ref.isRead()).map((ref) => ref.identifier)
            // A marker in `visited`, so an `href` read off the binding is followed as an alias's is. Its clones, copies
            // and `new URL(path, it)` are judged here alone, never as sources of their own.
            judge(
                reads.flatMap((id) => sinksOf(id, new Set([pattern]))),
                [],
            )
        }
    }
    /**
     * `new URL(path, <the request's URL>)`, made directly or on an alias of the URL or its string: an absolute URL on
     * the server's own host, reported where it is made, but in the proxy, where only its origin or a `baseUrl` of it is
     * (its redirects stay on the visitor's host), and once its origin is written over.
     */
    const urlOnRequest = (node) => {
        const sinks = sinksOf(node)
        if (sinks.some(({ kind }) => kind === 'rebased')) return
        if (!inProxy) return report(node)
        if (sinks.some(({ kind }) => kind === 'origin' || kind === 'baseUrl')) report(node)
    }
    // THE HEADERS UNDER ANOTHER NAME (the header half's selector knows `<x>.headers`, `headers()` and a name that says
    // header): a variable bound to `headers()`, `await headers()` or the request's `headers`, read for a header that
    // names the visitor (`const h = await headers(); h.get('host')`).
    const isHeadersHolder = (id) => {
        if (id?.type !== 'Identifier' || /header/i.test(id.name)) return false
        const declarator = declaratorOf(id)
        if (declarator?.id.type !== 'Identifier' || declarator.parent?.kind === 'var') return false
        // A `let` counts while nothing writes it again.
        if (referencesOf(declarator)[0] === undefined) return false
        let init = unwrap(declarator.init)
        if (init?.type === 'AwaitExpression') init = unwrap(init.argument)
        if (init?.type === 'CallExpression') return init.callee.type === 'Identifier' && init.callee.name === 'headers'
        return memberName(init) === 'headers' && isRequest(init.object)
    }
    const headerName = (node) => {
        const value =
            node?.type === 'Literal'
                ? node.value
                : node?.type === 'TemplateLiteral' && node.expressions.length === 0
                  ? node.quasis[0].value.cooked
                  : undefined
        return typeof value === 'string' && visitorHeaderPattern.test(value)
    }
    return {
        'CallExpression[callee.type="MemberExpression"]'(node) {
            const name = memberName(node.callee)
            if (
                /^(get|has|getAll)$/.test(name ?? '') &&
                isHeadersHolder(unwrap(node.callee.object)) &&
                headerName(node.arguments[0])
            ) {
                context.report({ node, messageId: 'header' })
            }
        },
        'MemberExpression[computed=true]'(node) {
            if (isHeadersHolder(unwrap(node.object)) && headerName(node.property)) {
                context.report({ node, messageId: 'header' })
            }
        },
        MemberExpression(node) {
            if (isRequestUrlString(node) || isWholeUrl(node)) judgeSinks(node)
        },
        ObjectPattern(node) {
            if (isRequestPattern(node)) judgeRequestPattern(node)
        },
        NewExpression(node) {
            if (isUrlOnRequest(node)) urlOnRequest(node)
            else if (isWholeUrl(node)) judgeSinks(node)
        },
        CallExpression(node) {
            if (isWholeUrl(node)) judgeSinks(node)
        },
    }
}
