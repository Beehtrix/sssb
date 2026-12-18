/**
 * The deadline of one LLM port call (`safeinsights/sssb#98`), shared by the real adapter and the fake one so a bad
 * value fails the same way in both.
 *
 * 25 s is the default because a request has 30 s: the app server's function has 30 s unless the deployment raises it
 * (`params.server.timeoutSeconds`, ./server-timeout.ts), and CloudFront waits 30 s for the server's answer whatever
 * the function's limit, so a raised limit does not raise this default (safeinsights/sssb#951). A call that is still
 * waiting at 25 s ends as an error the route can answer, where one that waits to 30 s ends as a killed invocation or a
 * 504 from the distribution. A job's handler on the CodeBuild runner, where no person waits, passes a longer `timeoutMs` on the
 * request; the in-process runner shares its invocation's limit (`adapters/real/jobs-in-process.ts`), so 25 s stays
 * right there.
 */
export const LLM_DEFAULT_TIMEOUT_MS = 25_000

/** The longest a timer can wait: Node fires one set for more than this after 1 ms. */
const LLM_MAX_TIMEOUT_MS = 2 ** 31 - 1

/**
 * The deadline for a call: what the request asked for, else `fallback`. A value that is not a positive number of
 * milliseconds a timer can wait (up to 2^31 - 1, about 24 days) is a bug in the caller, so it throws a `RangeError`
 * instead of becoming a call with no bound or one that ends at once (`0` and `Infinity` would be "now" and "never").
 */
export function llmTimeoutMs(requested: number | undefined, fallback: number = LLM_DEFAULT_TIMEOUT_MS): number {
    if (requested === undefined) return fallback
    if (!Number.isFinite(requested) || requested <= 0 || requested > LLM_MAX_TIMEOUT_MS) {
        throw new RangeError(
            `llm timeoutMs must be a positive number of milliseconds no more than ${LLM_MAX_TIMEOUT_MS}, got ${requested}`,
        )
    }
    return requested
}
