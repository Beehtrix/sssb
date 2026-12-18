import type { DigestBodySource } from '@sssb/kit/jobs/digest-email'

/**
 * The APP's digest source (the seam side of @sssb/kit/jobs/digest-email.ts).
 *
 * EMPTY REGISTRATION: this app has nothing to digest, so the framework's scheduled digest still
 * composes and sends — with its empty-state copy. Removing the capability would mean deleting a
 * framework job kind; leaving it registered-and-empty costs one line.
 */
export const digestBodies: DigestBodySource = async () => []
