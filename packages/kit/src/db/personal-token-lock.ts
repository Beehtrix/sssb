/**
 * The lock every mint of a person's personal API tokens takes in their tenant, each of their login approvals, and
 * `revokePersonalTokensIn` (`family.lockKey`; safeinsights/sssb#1075, #1124): one person's, across their teams, so a
 * revocation of every team's tokens waits for no fewer mints than it must. The tenant's uuid first, in lower case as
 * the lookups give it, so the free-form user id cannot make two keys read alike.
 */
export function personalTokenLockKey(tenantId: string, userId: string): string {
    return `sssb.personal-token-person ${tenantId.toLowerCase()} ${userId}`
}
