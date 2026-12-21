// @ts-check
// `sssb doctor`'s check of the secret scan's two branch lists (safeinsights/sssb#1128). The `secret-scan` job's step
// takes `PUSH_BRANCHES`, a copy of the workflow's `on.push.branches`, and a pull request's scan passes when the default
// branch is one of the COPY's names. A branch named there and not in the trigger is a branch whose pushes go unscanned
// with every pull request green. Reported, never failed, as the pins are: the workflow is the workspace's own file.
//
// It says `ok` only where it read both lists and found nothing it knows to skip a push. What it cannot read or weigh (an
// expression, a pattern that excludes, a path filter, an `if:` on a job or step that sets the variable or runs the range
// script, a script that names the variable, a trigger in another workflow, a file that is not YAML) is reported as not
// checked; an `if:` anywhere else is not followed. A YAML parser rather than a line reader: a misread here would call a
// gap closed.
import { parse } from 'yaml'

/** The variable the secret scan's range script reads, and the script's name. */
const VARIABLE = 'PUSH_BRANCHES'
const RANGE_SCRIPT = 'secret-scan-range.sh'

/** @typedef {{ status: 'ok' | 'report', title: string, lines: string[] }} Report */
/** @typedef {{ problems: string[], unread: string[], agreed: string | null }} Reading */

/** @param {unknown} value @returns {value is Record<string, unknown>} */
const isMap = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)

/** A script's own use of the variable other than reading it (`$PUSH_BRANCHES`): a name it may set. */
const NAMED_IN_SCRIPT = /(?<![$\w{])PUSH_BRANCHES\b/

/** A name as printed: a workflow's control characters must not reach the terminal. */
const shown = (/** @type {string[]} */ names) => names.join(', ').replace(/\p{Cc}/gu, '?')

/**
 * The workflow's push trigger, as GitHub reads `on`: `absent` (no push runs it), `called` (none of its own, but
 * another workflow's may), `any` (every branch), `none` (tags alone), or the `branches` list; `unread` says why not.
 * @param {unknown} on
 * @returns {{ kind: 'absent' | 'called' | 'any' | 'none' } | { kind: 'branches', branches: string[] } | { kind: 'unread', why: string }}
 */
function pushTrigger(on) {
    const events = typeof on === 'string' ? [on] : Array.isArray(on) ? on : isMap(on) ? Object.keys(on) : []
    if (!events.includes('push')) return { kind: events.includes('workflow_call') ? 'called' : 'absent' }
    const push = isMap(on) ? on['push'] : null
    if (push === null || push === undefined) return { kind: 'any' }
    if (!isMap(push)) return { kind: 'unread', why: 'on.push is not a mapping' }
    if ('branches-ignore' in push) return { kind: 'unread', why: 'on.push uses branches-ignore' }
    if (!('branches' in push)) return { kind: 'tags' in push || 'tags-ignore' in push ? 'none' : 'any' }
    const given = push['branches']
    const branches = typeof given === 'string' ? [given] : given
    if (!Array.isArray(branches) || !branches.every((name) => typeof name === 'string'))
        return { kind: 'unread', why: 'on.push.branches is not a list of names' }
    if (branches.some((name) => name.startsWith('!')))
        return { kind: 'unread', why: 'on.push.branches excludes with `!`, which doctor does not evaluate' }
    return { kind: 'branches', branches }
}

/**
 * Every `env` of the workflow, its jobs and their steps that sets the variable, whether an `if:` can skip the scan (a
 * job or step that sets the variable or runs the range script), and whether a step's script (`run`, or an action's
 * `with.script`) names the variable other than to read it.
 * @param {Record<string, unknown>} workflow
 */
function declarations(workflow) {
    /** @type {{ where: string, value: unknown }[]} */
    const declared = []
    let conditional = false
    let scripted = false
    const read = (/** @type {string} */ where, /** @type {unknown} */ env) => {
        if (!isMap(env) || !(VARIABLE in env)) return false
        declared.push({ where, value: env[VARIABLE] })
        return true
    }
    read('the workflow’s env', workflow['env'])
    for (const [id, job] of Object.entries(isMap(workflow['jobs']) ? workflow['jobs'] : {})) {
        if (!isMap(job)) continue
        const inJob = read(`job ${id}`, job['env'])
        let scans = inJob
        for (const step of Array.isArray(job['steps']) ? job['steps'] : []) {
            if (!isMap(step)) continue
            const inStep = read(`job ${id}`, step['env'])
            const run = typeof step['run'] === 'string' ? step['run'] : ''
            const runs = run.includes(RANGE_SCRIPT)
            scans ||= inStep || runs
            if ((inStep || runs) && step['if'] !== undefined) conditional = true
            const inputs = isMap(step['with']) ? step['with'] : {}
            scripted ||= [run, inputs['script']].some(
                (script) =>
                    typeof script === 'string' &&
                    script.split('\n').some((line) => !line.trimStart().startsWith('#') && NAMED_IN_SCRIPT.test(line)),
            )
        }
        if (scans && job['if'] !== undefined) conditional = true
    }
    return { declared, conditional, scripted }
}

/**
 * One workflow file that mentions the variable, judged.
 * @param {string} file
 * @param {string} text
 * @returns {Reading}
 */
function readWorkflow(file, text) {
    /** @type {Reading} */
    const reading = { problems: [], unread: [], agreed: null }
    const unread = (/** @type {string} */ why) => {
        reading.unread.push(`${file}: ${why}`)
        return reading
    }
    /** @type {unknown} */
    let workflow
    try {
        workflow = parse(text)
    } catch (error) {
        return unread(`not YAML doctor can read (${error instanceof Error ? error.message.split('\n')[0] : error})`)
    }
    if (!isMap(workflow)) return reading
    const { declared, conditional, scripted } = declarations(workflow)
    if (scripted) return unread(`a step's script names ${VARIABLE}, and doctor does not run scripts`)
    if (declared.length === 0)
        return JSON.stringify(workflow).includes(VARIABLE)
            ? unread(`it names ${VARIABLE} somewhere doctor does not read`)
            : reading
    const trigger = pushTrigger(workflow['on'])
    if (trigger.kind === 'unread') return unread(trigger.why)
    if (trigger.kind === 'called') return unread('it runs when called, so its caller holds the push trigger')
    // The lists are still compared under either of these, but agreeing no longer says every push is scanned.
    const skips = []
    if (conditional) skips.push(`an \`if:\` can skip the job or step that sets ${VARIABLE} or runs ${RANGE_SCRIPT}`)
    const push = isMap(workflow['on']) ? workflow['on']['push'] : null
    if (isMap(push) && ('paths' in push || 'paths-ignore' in push))
        skips.push('on.push filters by path, so some pushes run no scan')
    for (const why of skips) unread(why)

    for (const { where, value } of declared) {
        const at = `${file} (${shown([where])})`
        if (typeof value === 'string' && value.includes('${{')) {
            unread(`${VARIABLE} is an expression`)
            continue
        }
        // The script's `read -r -a` splits the FIRST line on blanks and never sees another. A number or a boolean is
        // passed as its text.
        const text = typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? value : ''
        const [first = '', ...rest] = String(text).split('\n')
        const named = [...new Set(first.split(/[ \t]+/).filter(Boolean))]
        const problems = []
        if (rest.some((line) => line.trim() !== ''))
            problems.push(`${at}: ${VARIABLE} has a second line, and the scan reads only the first`)
        if (named.length === 0) {
            // The range script fails a pull request's scan on an empty list, whatever pushes run the workflow.
            problems.push(`${at}: ${VARIABLE}'s first line names no branch, so every pull request's scan fails`)
        } else if (trigger.kind === 'absent' || trigger.kind === 'none') {
            problems.push(`${at}: ${VARIABLE} names ${shown(named)}, but no push to a branch runs this workflow`)
        } else if (trigger.kind === 'branches') {
            const unscanned = named.filter((name) => !trigger.branches.includes(name))
            const unnamed = trigger.branches.filter((name) => !named.includes(name))
            const patterns = trigger.branches.some((name) => /[*?+[\]]/.test(name))
            if (unscanned.length > 0)
                problems.push(
                    `${at}: ${VARIABLE} names ${shown(unscanned)}, which on.push.branches does not: a pull ` +
                        "request's scan takes a default branch of that name as scanned on push, and " +
                        (patterns
                            ? 'it is not unless a pattern there matches it, which doctor does not evaluate'
                            : 'it is not'),
                )
            if (unnamed.length > 0)
                problems.push(
                    `${at}: on.push.branches names ${shown(unnamed)}, which ${VARIABLE} does not: with such a ` +
                        "branch as the default one, every pull request's scan fails",
                )
        }
        reading.problems.push(...problems)
        if (problems.length === 0 && skips.length === 0) reading.agreed = file
    }
    return reading
}

/**
 * The one result, or none for a workspace whose workflows hold the variable's name in no key or value (the range script
 * fails by itself where it is missing).
 * @param {readonly { file: string, text: string }[]} workflows
 * @returns {Report[]}
 */
export function secretScanBranchReport(workflows) {
    const readings = workflows
        .filter(({ text }) => text.includes(VARIABLE))
        .map(({ file, text }) => readWorkflow(file, text))
    const problems = readings.flatMap((reading) => reading.problems)
    const unread = readings.flatMap((reading) => reading.unread)
    const agreed = [...new Set(readings.flatMap((reading) => reading.agreed ?? []))]
    if (problems.length > 0)
        return [
            {
                status: 'report',
                title:
                    `secret scan: ${VARIABLE} does not repeat on.push.branches (reported, not failed: make the two ` +
                    "lists name the same branches, in this workspace's own workflow)",
                lines: [...problems, ...unread.map((line) => `not checked: ${line}`)],
            },
        ]
    if (unread.length > 0)
        return [
            {
                status: 'report',
                title: `secret scan: not checked: doctor cannot compare ${VARIABLE} with on.push.branches; compare them yourself`,
                lines: unread,
            },
        ]
    if (agreed.length > 0)
        return [
            {
                status: 'ok',
                title: `secret scan: ${VARIABLE} agrees with the push trigger (${agreed.join(', ')})`,
                lines: [],
            },
        ]
    return []
}
