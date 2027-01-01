import type {
  BatchInvitationResult,
  InvitationBlockedReason,
} from '@/lib/api/contracts/invitations'

/**
 * The one copy for every invitation failure, in-app and on the emailed `/invite` page. The accept
 * and reject routes return `{ error: <kind> }` where `<kind>` is a machine code (e.g.
 * `no-seats-available`), and `requestJson` surfaces that code as the thrown error's `message`, so
 * every surface maps it through here and users see a sentence, not a kebab-case token. The
 * `/invite` page adds its own behaviour (retry, sign-in, open app) and the public page's trailing
 * period. Every reason an invitation can be blocked for has its line, so the invite page never
 * falls back.
 */
const INVITATION_ERROR_MESSAGES = {
  'missing-token': 'This invitation link is invalid',
  'invalid-token': 'This invitation link is invalid or has already been used',
  'invalid-invitation': 'This invitation is invalid or unavailable',
  'not-found': 'This invitation is invalid or unavailable',
  expired: 'This invitation has expired. Ask for a new one',
  'already-processed': 'This invitation has already been accepted or declined',
  'already-accepted': "You've already accepted this invitation",
  declined: 'You declined this invitation. Ask for a new one to join',
  cancelled: 'This invitation was cancelled. Ask for a new one to join',
  'email-mismatch': 'This invitation was sent to a different email address',
  'email-not-verified': 'Verify your email address to respond to this invitation',
  'user-not-found': "Your account couldn't be found. Sign out and sign back in",
  'already-member': "You're already a member",
  'already-in-organization': "You're already in an organization. Leave it before accepting",
  'search-only-member':
    "You have Search-only access here and can't join its workspaces. Ask an admin for Platform access, then accept again",
  'no-seats-available':
    'This organization has no seats left. Ask an admin to add seats, then try again',
  'upgrade-required':
    'The workspace owner needs an active paid plan before you can join. Ask them to upgrade, then try again',
  'external-requires-paid-plan':
    'External collaborators need their own paid plan. Upgrade, or ask the organization to invite you as a member, which uses one of their seats',
  'disclosure-outdated': 'This invitation changed. Review it and accept again',
  'workspace-not-found': "The workspace for this invitation couldn't be found",
  'server-error': "Couldn't process invitation. Try again",
  unauthorized: 'Sign in to accept this invitation',
  forbidden: "You can't accept this invitation. Check that you're signed in with the right account",
  'network-error': "Couldn't connect. Check your connection and try again",
} as const satisfies Record<string, string> & Record<InvitationBlockedReason, string>

/** Every invitation failure code that has its own copy. */
export type InvitationErrorCode = keyof typeof INVITATION_ERROR_MESSAGES

/**
 * Maps an invitation error code (the thrown message from a failed accept/reject
 * request) to friendly copy, falling back to `fallback` for anything else, such
 * as a dropped connection's message.
 */
export function getInvitationErrorMessage(code: string, fallback: string): string {
  return isInvitationErrorCode(code) ? INVITATION_ERROR_MESSAGES[code] : fallback
}

/** The same copy as a sentence, for the public `/invite` page, which ends its lines with a period. */
export function getPublicInvitationErrorMessage(code: InvitationErrorCode): string {
  return `${INVITATION_ERROR_MESSAGES[code]}.`
}

/** Whether `code` is an invitation failure code with its own copy. */
export function isInvitationErrorCode(code: string): code is InvitationErrorCode {
  return Object.hasOwn(INVITATION_ERROR_MESSAGES, code)
}

/** Distinct failure reasons listed in full before the remainder is counted instead. */
const MAX_LISTED_FAILURE_REASONS = 3

/**
 * Builds the submit error for a batch where some or all invitations failed.
 *
 * The server rejects per email and every reason names its own address, so the
 * reasons are listed rather than collapsed to the first one: inviting several
 * people who are all ineligible for the chosen membership is the common
 * multi-failure case, and reporting one of them hides who else needs attention.
 * Identical reasons are deduplicated, and beyond
 * {@link MAX_LISTED_FAILURE_REASONS} the tail is counted rather than listed so a
 * large batch cannot bury the modal in near-identical sentences.
 */
export function buildInviteFailureMessage(
  failures: BatchInvitationResult['failed'],
  attemptedCount: number
): string {
  if (failures.length === 1) return failures[0].error

  const headline =
    failures.length >= attemptedCount
      ? `None of the ${failures.length} invitations could be sent.`
      : `${failures.length} of ${attemptedCount} invitations could not be sent.`

  const reasons = [...new Set(failures.map((failure) => failure.error))]
  const listed = reasons.slice(0, MAX_LISTED_FAILURE_REASONS)
  const remaining = reasons.length - listed.length

  return [headline, ...listed, remaining > 0 ? `And ${remaining} more.` : null]
    .filter(Boolean)
    .join(' ')
}
