// @ts-check
// The storage bucket's rule for uploads a machine caller never confirmed (safeinsights/sssb#612), in a module of its own
// with no CDK in it, so a check outside this package can read it (tests/tooling/machine-upload-lifecycle.test.ts).

/**
 * Where @sssb/kit has a machine caller's upload land before it is confirmed (`MACHINE_UPLOAD_STAGED_PREFIX`, the kit's
 * server-lib/machine-upload.ts). The trailing slash is load-bearing: a confirmed upload is kept under `machine-uploads/`,
 * and nothing here may expire it. This package never imports the kit (ADR-0014, rule 4), so the test holds the two to
 * each other.
 */
export const MACHINE_UPLOAD_STAGED_PREFIX = 'machine-uploads-staged/'

/**
 * After how many days the bucket expires an object under it. An upload target is valid for fifteen minutes and a caller
 * confirms right after it sends, so two days is long past any confirm, and leaves a day to look at what went wrong.
 */
export const MACHINE_UPLOAD_STAGED_EXPIRY_DAYS = 2
