/** What a mocked data function hands its `alongside` work as the transaction, for a route test to look for. */
export const TRX = { isTransaction: true }

/**
 * A stand-in for a data function that takes an `alongside` (its last argument: the route's audit row), as the real one
 * behaves when its write happens: it runs that work in its transaction, then answers `result`. `row` is what the work
 * is handed, where that is not the result itself. A mock that only answers would let a route that forgot its audit row
 * pass.
 */
export function commits(result: unknown, row: unknown = result) {
    return async (...args: unknown[]): Promise<unknown> => {
        const alongside = args.at(-1)
        if (typeof alongside === 'function') await alongside(TRX, row)
        return result
    }
}
